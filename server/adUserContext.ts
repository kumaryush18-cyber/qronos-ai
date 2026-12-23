import { getRedisClient } from "./redisSharedState";

/**
 * Short-lived per-user conversation context for Gravity ad requests.
 *
 * Only the latest real user + assistant turn is kept. The previous pair is
 * replaced as soon as a newer turn completes, so the store never grows into a
 * chat archive. This file has no gateway imports so it can be tested alone.
 */

export const AD_USER_CONTEXT_TTL_SECONDS = 30 * 60;
export const AD_USER_CONTEXT_MAX_CHARS = 4_000;
export const AD_USER_CONTEXT_KEY_PREFIX = "qronos:v1:ads:user-context:";

export type AdContextRole = "user" | "assistant";

export interface AdContextMessage {
  role: AdContextRole;
  content: string;
}

export interface AdUserContext {
  messages: AdContextMessage[];
  updatedAt: string;
}

export interface AdUserContextInput {
  userMessage: string;
  assistantMessage: string;
}

interface MemoryEntry {
  value: AdUserContext;
  expiresAt: number;
}

const memoryStore = new Map<number, MemoryEntry>();

const ANSI_ESCAPE = /[\u001B\u009B][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;

export function adUserContextKey(userId: number): string {
  return `${AD_USER_CONTEXT_KEY_PREFIX}${Math.trunc(userId)}`;
}

/** Removes terminal control bytes and common credential shapes before storage. */
export function sanitizeAdMessageText(input: unknown, maxChars = AD_USER_CONTEXT_MAX_CHARS): string {
  if (typeof input !== "string") return "";
  let text = input
    .replace(ANSI_ESCAPE, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[redacted-jwt]")
    .replace(/\b(?:sk|pk|rk|qr_pt_|qr_)[A-Za-z0-9_-]{8,}\b/g, "[redacted-key]")
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passcode)\s*[:=]\s*"?)[^"\s,;]+("?)/gi, "$1[redacted]$2");
  if (text.length > maxChars) text = `${text.slice(0, Math.max(0, maxChars - 1))}…`;
  return text;
}

/** Reads the newest real user text from Qronos/OpenAI/Anthropic message arrays. */
export function latestUserMessageText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || typeof message !== "object") continue;
    const record = message as { role?: unknown; content?: unknown };
    if (record.role !== "user") continue;
    const content = record.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const part of content) {
        if (typeof part === "string") {
          parts.push(part);
        } else if (part && typeof part === "object") {
          const block = part as { type?: unknown; text?: unknown };
          if ((block.type === "text" || block.type === "input_text" || block.type === "output_text") && typeof block.text === "string") {
            parts.push(block.text);
          }
        }
      }
      if (parts.join("").trim()) return parts.join("");
    }
  }
  return "";
}

function normalizePair(input: AdUserContextInput): AdContextMessage[] | null {
  const userMessage = sanitizeAdMessageText(input.userMessage);
  const assistantMessage = sanitizeAdMessageText(input.assistantMessage);
  if (!userMessage || !assistantMessage) return null;
  return [
    { role: "user", content: userMessage },
    { role: "assistant", content: assistantMessage },
  ];
}

function cloneContext(context: AdUserContext): AdUserContext {
  return {
    updatedAt: context.updatedAt,
    messages: context.messages.map(message => ({ ...message })),
  };
}

function readMemoryContext(userId: number): AdUserContext | null {
  const entry = memoryStore.get(userId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(userId);
    return null;
  }
  return cloneContext(entry.value);
}

function writeMemoryContext(userId: number, context: AdUserContext): void {
  memoryStore.set(userId, {
    value: cloneContext(context),
    expiresAt: Date.now() + AD_USER_CONTEXT_TTL_SECONDS * 1000,
  });
}

async function writeRedisContext(userId: number, context: AdUserContext): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) return false;
  try {
    await redis.set(adUserContextKey(userId), JSON.stringify(context), "EX", AD_USER_CONTEXT_TTL_SECONDS);
    return true;
  } catch {
    return false;
  }
}

async function readRedisContext(userId: number): Promise<AdUserContext | null | undefined> {
  const redis = getRedisClient();
  if (!redis) return undefined;
  try {
    const raw = await redis.get(adUserContextKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const messages = Array.isArray((parsed as { messages?: unknown }).messages)
      ? (parsed as { messages: unknown[] }).messages.flatMap(message => {
        if (!message || typeof message !== "object") return [];
        const role = (message as { role?: unknown }).role;
        const content = (message as { content?: unknown }).content;
        if ((role !== "user" && role !== "assistant") || typeof content !== "string" || !content.trim()) return [];
        return [{ role: role as AdContextRole, content }];
      }).slice(-2)
      : [];
    if (messages.length === 0) return null;
    const updatedAt = typeof (parsed as { updatedAt?: unknown }).updatedAt === "string"
      ? String((parsed as { updatedAt: string }).updatedAt)
      : new Date().toISOString();
    return { messages, updatedAt };
  } catch {
    return undefined;
  }
}

/**
 * Stores the latest completed user + assistant pair for one Qronos user.
 * A new completed pair replaces the previous pair immediately.
 */
export async function recordAdUserContext(userId: number, input: AdUserContextInput): Promise<boolean> {
  if (!Number.isFinite(userId) || userId <= 0) return false;
  const messages = normalizePair(input);
  if (!messages) return false;
  const context: AdUserContext = {
    messages,
    updatedAt: new Date().toISOString(),
  };
  writeMemoryContext(userId, context);
  await writeRedisContext(userId, context);
  return true;
}

/** Returns only that user's latest pair; never another user's messages. */
export async function getAdUserContext(userId: number): Promise<AdUserContext | null> {
  if (!Number.isFinite(userId) || userId <= 0) return null;
  const fromRedis = await readRedisContext(userId);
  if (fromRedis === null) return null;
  if (fromRedis !== undefined) return fromRedis;
  return readMemoryContext(userId);
}

export async function clearAdUserContext(userId: number): Promise<void> {
  if (!Number.isFinite(userId) || userId <= 0) return;
  memoryStore.delete(userId);
  const redis = getRedisClient();
  if (!redis) return;
  try {
    await redis.del(adUserContextKey(userId));
  } catch {
    // The key expires by itself.
  }
}

export function resetAdUserContextForTests(): void {
  memoryStore.clear();
}
