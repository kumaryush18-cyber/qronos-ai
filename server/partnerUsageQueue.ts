import { sql } from "drizzle-orm";
import { getDb } from "./db";
import {
  normalizePartnerUsageRollup,
  type NormalizedPartnerUsageRollup,
  type PartnerUsageRollupInput,
} from "./partnerUsageRollup";

const pendingRollups = new Map<string, NormalizedPartnerUsageRollup>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
const FLUSH_MS = 5000;
const MAX_BATCH = 50;

function rollupKey(row: NormalizedPartnerUsageRollup): string {
  return `${row.partnerId}|${row.day}|${row.modelId}|${row.apiKeyId}|${row.billingSource}`;
}

/**
 * Queue partner usage in memory. A small batch is written later to reduce
 * database round trips and TiDB RU usage during high partner traffic.
 */
export function queuePartnerUsageRollup(input: PartnerUsageRollupInput): void {
  const row = normalizePartnerUsageRollup(input);
  if (!row) return;
  const key = rollupKey(row);
  const existing = pendingRollups.get(key);
  if (existing) {
    existing.requestCount += row.requestCount;
    existing.errorCount += row.errorCount;
    existing.inputTokens += row.inputTokens;
    existing.outputTokens += row.outputTokens;
    existing.totalTokens += row.totalTokens;
    existing.paygChargeNanos += row.paygChargeNanos;
    existing.tokenPlanTokensDeducted += row.tokenPlanTokensDeducted;
    existing.paygEquivalentNanos += row.paygEquivalentNanos;
  } else {
    pendingRollups.set(key, { ...row });
  }
  if (pendingRollups.size >= MAX_BATCH) {
    void flushPartnerUsageRollups();
    return;
  }
  if (!flushTimer) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flushPartnerUsageRollups();
    }, FLUSH_MS);
    flushTimer.unref?.();
  }
}

export async function flushPartnerUsageRollups(): Promise<void> {
  if (flushing || pendingRollups.size === 0) return;
  flushing = true;
  const rows = [...pendingRollups.values()];
  pendingRollups.clear();
  try {
    const db = await getDb();
    if (!db) return;
    const valuesSql = sql.join(
      rows.map(row => sql`(${row.partnerId}, ${row.day}, ${row.modelId}, ${row.apiKeyId}, ${row.billingSource}, ${row.requestCount}, ${row.errorCount}, ${row.inputTokens}, ${row.outputTokens}, ${row.totalTokens}, ${row.paygChargeNanos}, ${row.tokenPlanTokensDeducted}, ${row.paygEquivalentNanos})`),
      sql`, `,
    );
    await db.execute(sql`
      INSERT INTO \`partner_usage_daily\` (
        \`partnerId\`, \`day\`, \`modelId\`, \`apiKeyId\`, \`billingSource\`,
        \`requestCount\`, \`errorCount\`, \`inputTokens\`, \`outputTokens\`, \`totalTokens\`,
        \`paygChargeNanos\`, \`tokenPlanTokensDeducted\`, \`paygEquivalentNanos\`
      ) VALUES ${valuesSql}
      ON DUPLICATE KEY UPDATE
        \`requestCount\` = \`requestCount\` + VALUES(\`requestCount\`),
        \`errorCount\` = \`errorCount\` + VALUES(\`errorCount\`),
        \`inputTokens\` = \`inputTokens\` + VALUES(\`inputTokens\`),
        \`outputTokens\` = \`outputTokens\` + VALUES(\`outputTokens\`),
        \`totalTokens\` = \`totalTokens\` + VALUES(\`totalTokens\`),
        \`paygChargeNanos\` = \`paygChargeNanos\` + VALUES(\`paygChargeNanos\`),
        \`tokenPlanTokensDeducted\` = \`tokenPlanTokensDeducted\` + VALUES(\`tokenPlanTokensDeducted\`),
        \`paygEquivalentNanos\` = \`paygEquivalentNanos\` + VALUES(\`paygEquivalentNanos\`),
        \`updatedAt\` = CURRENT_TIMESTAMP
    `);
  } catch (error) {
    console.warn("[partner-usage] batched rollup flush failed:", error instanceof Error ? error.message : String(error));
  } finally {
    flushing = false;
    if (pendingRollups.size > 0 && !flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushPartnerUsageRollups();
      }, FLUSH_MS);
      flushTimer.unref?.();
    }
  }
}

/** For tests or graceful shutdown: drop queued rows without writing. */
export function resetPartnerUsageQueueForTests(): void {
  pendingRollups.clear();
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  flushing = false;
}
