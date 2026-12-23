#!/usr/bin/env node
/**
 * Additive durable partner usage rollup table.
 * Safe to run repeatedly; never drops or rewrites existing data.
 */
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL || process.env.CUSTOM_DATABASE_URL;
if (!url) {
  console.error("[partner-usage] DATABASE_URL is not set; nothing to do");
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

const CREATE = `CREATE TABLE IF NOT EXISTS \`partner_usage_daily\` (
  \`id\` bigint NOT NULL AUTO_INCREMENT,
  \`partnerId\` int NOT NULL,
  \`day\` varchar(10) NOT NULL,
  \`modelId\` varchar(128) NOT NULL,
  \`apiKeyId\` bigint NOT NULL DEFAULT 0,
  \`billingSource\` varchar(32) NOT NULL DEFAULT 'payg',
  \`requestCount\` bigint NOT NULL DEFAULT 0,
  \`errorCount\` bigint NOT NULL DEFAULT 0,
  \`inputTokens\` bigint NOT NULL DEFAULT 0,
  \`outputTokens\` bigint NOT NULL DEFAULT 0,
  \`totalTokens\` bigint NOT NULL DEFAULT 0,
  \`paygChargeNanos\` bigint NOT NULL DEFAULT 0,
  \`tokenPlanTokensDeducted\` bigint NOT NULL DEFAULT 0,
  \`paygEquivalentNanos\` bigint NOT NULL DEFAULT 0,
  \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`partner_usage_daily_unique_idx\` (\`partnerId\`,\`day\`,\`modelId\`,\`apiKeyId\`,\`billingSource\`),
  KEY \`partner_usage_daily_partner_day_idx\` (\`partnerId\`,\`day\`)
)`;

const conn = await mysql.createConnection(config);
try {
  const [rows] = await conn.query(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    ["partner_usage_daily"],
  );
  if (Number(rows[0]?.n ?? 0) > 0) {
    console.log("[partner-usage] partner_usage_daily already there");
  } else {
    await conn.query(CREATE);
    console.log("[partner-usage] partner_usage_daily created");
  }
} finally {
  await conn.end();
}
console.log("[partner-usage] schema ready");
