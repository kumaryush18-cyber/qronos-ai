#!/usr/bin/env node
/**
 * Additive seed for the free Particle 1 model and its Agentastic provider row.
 * Safe to run many times; never drops tables or resets unrelated columns.
 */
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL || process.env.CUSTOM_DATABASE_URL;
if (!url) {
  console.error("[particle] DATABASE_URL is not set; nothing to do");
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

const DESCRIPTION =
  "Particle 1 is a free coding and reasoning model routed through Agentastic. Free for all Qronos AI users while Particle 1 is unlimited.";
const CAPABILITIES = JSON.stringify(["reasoning", "coding", "streaming"]);

const conn = await mysql.createConnection(config);
try {
  await conn.query(
    `INSERT INTO \`provider_configs\`
      (slug, displayName, baseUrl, enabled, supportsVision, supportsDocuments)
     VALUES ('particle', 'Particle', 'https://api.agentastic.ai/v1', 1, 0, 0)
     ON DUPLICATE KEY UPDATE
       displayName = VALUES(displayName),
       baseUrl = VALUES(baseUrl)`,
  );
  console.log("[particle] provider_configs row ready (particle)");

  await conn.query(
    `INSERT INTO \`model_configs\`
      (modelId, providerSlug, displayName, description, capabilities, enabled, minTier, isPayg, isBundle, isTokenPlan)
     VALUES ('particle-free', 'particle', 'Particle 1', ?, ?, 1, 'free', 1, 1, 1)
     ON DUPLICATE KEY UPDATE
       providerSlug = VALUES(providerSlug),
       displayName = VALUES(displayName),
       description = VALUES(description),
       capabilities = VALUES(capabilities),
       minTier = 'free',
       isPayg = 1,
       isBundle = 1,
       isTokenPlan = 1`,
    [DESCRIPTION, CAPABILITIES],
  );
  console.log("[particle] model_configs row ready (particle-free, free, all key groups)");
} finally {
  await conn.end();
}
console.log("[particle] seed ready");
