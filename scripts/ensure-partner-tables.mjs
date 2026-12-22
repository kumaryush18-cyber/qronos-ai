#!/usr/bin/env node
/**
 * Additive partner schema + seed for the Altare AI partner account.
 * Safe to run many times; never drops or rewrites existing columns.
 */
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL || process.env.CUSTOM_DATABASE_URL;
if (!url) {
  console.error("[partner] DATABASE_URL is not set; nothing to do");
  process.exit(1);
}
const parsed = new URL(url);
const config = {
  host: parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username),
  password: decodeURIComponent(parsed.password),
  database: parsed.pathname.replace(/^\//, "").split("?")[0],
  connectTimeout: 15000,
  multipleStatements: false,
};
if (/tidbcloud\.com|aivencloud\.com/i.test(parsed.hostname)) config.ssl = { rejectUnauthorized: true };

const PARTNER_ACCOUNTS = `CREATE TABLE IF NOT EXISTS \`partner_accounts\` (
  \`id\` int NOT NULL AUTO_INCREMENT,
  \`userId\` int NOT NULL,
  \`name\` varchar(160) NOT NULL,
  \`status\` enum('active','paused','blocked') NOT NULL DEFAULT 'active',
  \`billingKeyGroup\` varchar(32) NOT NULL DEFAULT 'payg',
  \`allowedModels\` text NOT NULL,
  \`requireSignature\` boolean NOT NULL DEFAULT false,
  \`signingSecretEncrypted\` text,
  \`requestsPerMinute\` int NOT NULL DEFAULT 6000,
  \`maxConcurrent\` int NOT NULL DEFAULT 200,
  \`perUserRequestsPerMinute\` int NOT NULL DEFAULT 60,
  \`perUserMaxConcurrent\` int NOT NULL DEFAULT 3,
  \`queueMaxSize\` int NOT NULL DEFAULT 500,
  \`queueMaxWaitMs\` int NOT NULL DEFAULT 10000,
  \`notes\` varchar(512),
  \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`partner_accounts_user_unique_idx\` (\`userId\`),
  KEY \`partner_accounts_status_idx\` (\`status\`),
  CONSTRAINT \`partner_accounts_userId_users_id_fk\` FOREIGN KEY (\`userId\`) REFERENCES \`users\`(\`id\`) ON DELETE CASCADE ON UPDATE NO ACTION
)`;

const PARTNER_API_KEYS = `CREATE TABLE IF NOT EXISTS \`partner_api_keys\` (
  \`id\` bigint NOT NULL AUTO_INCREMENT,
  \`partnerId\` int NOT NULL,
  \`label\` varchar(100) NOT NULL,
  \`keyPrefix\` varchar(32) NOT NULL,
  \`keyHash\` varchar(128) NOT NULL,
  \`billingKeyGroup\` varchar(32) NULL,
  \`status\` enum('active','revoked') NOT NULL DEFAULT 'active',
  \`lastUsedAt\` timestamp NULL,
  \`revokedAt\` timestamp NULL,
  \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`partner_api_keys_keyHash_unique\` (\`keyHash\`),
  KEY \`partner_api_keys_partner_status_idx\` (\`partnerId\`,\`status\`),
  CONSTRAINT \`partner_api_keys_partnerId_partner_accounts_id_fk\` FOREIGN KEY (\`partnerId\`) REFERENCES \`partner_accounts\`(\`id\`) ON DELETE CASCADE ON UPDATE NO ACTION
)`;

async function tableExists(conn, table) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?`,
    [table],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
    [table, column],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

async function indexExists(conn, table, index) {
  const [rows] = await conn.query(
    `SELECT COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
    [table, index],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

const conn = await mysql.createConnection(config);
const notes = [];
try {
  if (!(await tableExists(conn, "partner_accounts"))) {
    await conn.query(PARTNER_ACCOUNTS);
    notes.push("partner_accounts created");
  } else {
    notes.push("partner_accounts already there");
  }
  if (!(await tableExists(conn, "partner_api_keys"))) {
    await conn.query(PARTNER_API_KEYS);
    notes.push("partner_api_keys created");
  } else {
    notes.push("partner_api_keys already there");
  }

  for (const [column, definition] of [
    ["requireSignature", "boolean NOT NULL DEFAULT false"],
    ["signingSecretEncrypted", "text NULL"],
  ]) {
    if (!(await columnExists(conn, "partner_accounts", column))) {
      await conn.query(`ALTER TABLE \`partner_accounts\` ADD COLUMN \`${column}\` ${definition}`);
      notes.push(`partner_accounts.${column} added`);
    }
  }

  for (const [column, definition] of [
    ["billingKeyGroup", "varchar(32) NULL"],
  ]) {
    if (!(await columnExists(conn, "partner_api_keys", column))) {
      await conn.query(`ALTER TABLE \`partner_api_keys\` ADD COLUMN \`${column}\` ${definition}`);
      notes.push(`partner_api_keys.${column} added`);
    }
  }

  for (const [column, definition] of [
    ["partnerId", "int NULL"],
    ["partnerEndUserId", "varchar(128) NULL"],
    ["partnerApiKeyId", "bigint NULL"],
  ]) {
    if (!(await columnExists(conn, "usage_events", column))) {
      await conn.query(`ALTER TABLE \`usage_events\` ADD COLUMN \`${column}\` ${definition}`);
      notes.push(`usage_events.${column} added`);
    }
  }
  for (const [index, definition] of [
    ["usage_events_partner_time_idx", "(`partnerId`,`createdAt`)"],
    ["usage_events_partner_end_user_time_idx", "(`partnerId`,`partnerEndUserId`,`createdAt`)"],
  ]) {
    if (!(await indexExists(conn, "usage_events", index))) {
      await conn.query(`CREATE INDEX \`${index}\` ON \`usage_events\` ${definition}`);
      notes.push(`${index} added`);
    }
  }

  // Seed Altare AI for the provided verified Qronos account.
  const [users] = await conn.query(
    "SELECT id, name, email FROM `users` WHERE LOWER(email) = ? LIMIT 1",
    ["jingxo148@gmail.com"],
  );
  const partnerUser = users[0];
  if (!partnerUser) {
    notes.push("Altare AI partner seed skipped: jingxo148@gmail.com user not found");
  } else {
    const [existing] = await conn.query(
      "SELECT id, name FROM `partner_accounts` WHERE userId = ? LIMIT 1",
      [partnerUser.id],
    );
    if (existing[0]) {
      notes.push(`Altare AI partner already exists (id=${existing[0].id})`);
    } else {
      const [enabledModels] = await conn.query(
        "SELECT modelId FROM `model_configs` WHERE enabled = 1 ORDER BY modelId",
      );
      const ids = enabledModels.map(row => row.modelId).filter(Boolean);
      await conn.query(
        `INSERT INTO \`partner_accounts\`
          (userId, name, status, billingKeyGroup, allowedModels, requestsPerMinute, maxConcurrent,
           perUserRequestsPerMinute, perUserMaxConcurrent, queueMaxSize, queueMaxWaitMs, notes)
         VALUES (?, ?, 'active', 'payg', ?, 6000, 200, 60, 3, 500, 10000, ?)`,
        [
          partnerUser.id,
          "Altare AI",
          JSON.stringify(ids),
          "Partner account for Altare AI",
        ],
      );
      notes.push(`Altare AI partner created for userId=${partnerUser.id}`);
    }
  }
} finally {
  await conn.end();
}
for (const note of notes) console.log(`[partner] ${note}`);
console.log("[partner] schema ready");
