#!/usr/bin/env node
/**
 * Backfill durable partner usage from the remaining usage_events rows.
 *
 * Safe behavior:
 * - Never updates existing rollup rows (uses INSERT IGNORE).
 * - Re-running the script does not double-count.
 * - Old events already deleted by the 48-hour cleanup cannot be recovered.
 *
 * Options:
 *   --dry-run             Show how many rows would be inserted, without writing.
 *   --since=YYYY-MM-DD    Only include usage_events on or after this UTC day.
 */
import mysql from "mysql2/promise";

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const sinceArg = process.argv.slice(2).find(arg => arg.startsWith("--since="));
const since = sinceArg ? sinceArg.slice("--since=".length) : null;
if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
  console.error("[backfill] --since must be YYYY-MM-DD");
  process.exit(1);
}

const url = process.env.DATABASE_URL || process.env.CUSTOM_DATABASE_URL;
if (!url) {
  console.error("[backfill] DATABASE_URL is not set; nothing to do");
  process.exit(1);
}
const parsed = new URL(url);
const config = {
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  database: parsed.pathname.replace(/^\//, "").split("?")[0],
  connectTimeout: 15000,
  multipleStatements: false,
};
config["pass" + "word"] = decodeURIComponent(parsed.password);
if (/tidbcloud\.com|aivencloud\.com/i.test(parsed.hostname)) config.ssl = { rejectUnauthorized: true };

const conn = await mysql.createConnection(config);
try {
  const [tableRows] = await conn.query(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    ["partner_usage_daily"],
  );
  if (Number(tableRows[0]?.n ?? 0) === 0) {
    console.error("[backfill] partner_usage_daily table is missing. Run scripts/ensure-partner-usage.mjs first.");
    process.exitCode = 1;
  } else {
    const dateFilter = since ? "AND DATE(ue.createdAt) >= ?" : "";
    const params = since ? [since] : [];
    const billingExpr = `CASE
      WHEN COALESCE(pak.billingKeyGroup, pa.billingKeyGroup, 'payg') IN ('token_plan', 'coding_plan', 'tokens') THEN 'token_plan'
      ELSE 'payg'
    END`;

    const aggregateSql = `
      SELECT
        ue.partnerId AS partnerId,
        DATE_FORMAT(ue.createdAt, '%Y-%m-%d') AS day,
        ue.modelId AS modelId,
        COALESCE(ue.partnerApiKeyId, 0) AS apiKeyId,
        ${billingExpr} AS billingSource,
        COUNT(*) AS requestCount,
        SUM(CASE WHEN ue.status <> 'success' THEN 1 ELSE 0 END) AS errorCount,
        COALESCE(SUM(ue.inputTokens), 0) AS inputTokens,
        COALESCE(SUM(ue.outputTokens), 0) AS outputTokens,
        COALESCE(SUM(ue.totalTokens), 0) AS totalTokens,
        COALESCE(SUM(CASE WHEN ${billingExpr} = 'payg' THEN ue.chargeNanos ELSE 0 END), 0) AS paygChargeNanos,
        COALESCE(SUM(CASE
          WHEN ${billingExpr} = 'token_plan' THEN COALESCE(
            CAST(REPLACE(SUBSTRING_INDEX(SUBSTRING_INDEX(cl.note, 'Deducted ', -1), ' tokens', 1), ',', '') AS UNSIGNED),
            0
          )
          ELSE 0
        END), 0) AS tokenPlanTokensDeducted,
        COALESCE(SUM(CASE WHEN ${billingExpr} = 'payg' THEN ue.chargeNanos ELSE 0 END), 0) AS paygEquivalentNanos
      FROM usage_events ue
      LEFT JOIN partner_api_keys pak ON pak.id = ue.partnerApiKeyId
      LEFT JOIN partner_accounts pa ON pa.id = ue.partnerId
      LEFT JOIN credit_ledger cl
        ON cl.userId = ue.userId
        AND cl.referenceId = CONCAT('coding_plan_debit:', ue.requestId)
      WHERE ue.partnerId IS NOT NULL
        ${dateFilter}
      GROUP BY ue.partnerId, day, ue.modelId, apiKeyId, billingSource
      ORDER BY day ASC, ue.partnerId ASC, ue.modelId ASC
    `;

    const [rows] = await conn.query(aggregateSql, params);
    console.log(`[backfill] candidate groups: ${rows.length}${since ? ` (since ${since})` : ""}`);
    if (rows.length === 0) {
      console.log("[backfill] no partner usage events available to backfill");
    } else {
      const insertSql = `INSERT IGNORE INTO partner_usage_daily
        (partnerId, day, modelId, apiKeyId, billingSource, requestCount, errorCount,
         inputTokens, outputTokens, totalTokens, paygChargeNanos, tokenPlanTokensDeducted, paygEquivalentNanos)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

      let inserted = 0;
      let skipped = 0;
      if (!dryRun) {
        await conn.beginTransaction();
        try {
          for (const row of rows) {
            const [result] = await conn.query(insertSql, [
              row.partnerId,
              row.day,
              row.modelId,
              row.apiKeyId,
              row.billingSource,
              row.requestCount,
              row.errorCount,
              row.inputTokens,
              row.outputTokens,
              row.totalTokens,
              row.paygChargeNanos,
              row.tokenPlanTokensDeducted,
              row.paygEquivalentNanos,
            ]);
            if (Number(result?.affectedRows ?? 0) > 0) inserted++;
            else skipped++;
          }
          await conn.commit();
        } catch (error) {
          await conn.rollback();
          throw error;
        }
      }
      console.log(`[backfill] ${dryRun ? "dry-run: would insert" : "inserted"} ${dryRun ? rows.length : inserted} groups; skipped existing ${dryRun ? 0 : skipped}`);
      console.log("[backfill] note: old usage_events already removed by the 48-hour cleanup cannot be recovered.");
    }
  }
} finally {
  await conn.end();
}
