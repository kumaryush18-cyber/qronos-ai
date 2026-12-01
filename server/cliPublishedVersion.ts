// What version of the CLI the gateway expects.
//
// The rule the owner asked for, in one sentence: every new release becomes the
// minimum, automatically. Nobody should have to remember to bump a constant in a
// second repository after publishing.
//
// How that is kept without a manual step: the newest version is read from npm's
// own registry, where the publish already happened. The read is cached for ten
// minutes and bounded by a short timeout, and every failure falls back to the
// constant — a registry that is slow or down must never lock a user out.
//
// Order of precedence:
//   1. QRONOS_CLI_MIN_VERSION / QRONOS_CLI_LATEST_VERSION (an emergency override);
//   2. the newest version on npm (min = latest);
//   3. the constant in this repo.

import { CLI_LATEST_VERSION, resolveCliVersionInfo, type CliVersionInfo } from "./cliVersionGate";

/** Where the published version lives. */
export const NPM_LATEST_URL = "https://registry.npmjs.org/qronos-cli/latest";

/** A packument read is small, but a slow registry must not hold a request open. */
const TIMEOUT_MS = 2_500;

/** Ten minutes: a release lands, and every client learns it within one cache window. */
const CACHE_MS = 10 * 60 * 1000;

const SEMVER = /^\d+\.\d+\.\d+$/;

interface CacheEntry {
  version: string;
  at: number;
}

let cached: CacheEntry | undefined;

export interface PublishedVersionDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Seam for tests. */
  timeoutMs?: number;
}

/** Read `version` out of a packument reply, or nothing. */
export function versionFromPackument(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const version = (payload as { version?: unknown }).version;
  if (typeof version !== "string") return undefined;
  const trimmed = version.trim();
  return SEMVER.test(trimmed) ? trimmed : undefined;
}

/** Forget the cache. Used by the tests and after a deliberate rollback. */
export function resetPublishedVersionCache(): void {
  cached = undefined;
}

/**
 * The newest published CLI version, or undefined when npm could not answer.
 *
 * Never throws: this runs on a path a user is waiting on, so a failure is simply
 * "no answer", and the caller falls back.
 */
export async function fetchPublishedCliVersion(deps: PublishedVersionDeps = {}): Promise<string | undefined> {
  const now = deps.now ?? Date.now;
  if (cached && now() - cached.at < CACHE_MS) return cached.version;

  const doFetch = deps.fetchImpl ?? fetch;
  try {
    const response = await doFetch(NPM_LATEST_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
    });
    if (!response.ok) return cached?.version;
    const version = versionFromPackument(await response.json());
    if (!version) return cached?.version;
    cached = { version, at: now() };
    return version;
  } catch {
    // Offline, slow, or a malformed reply: keep whatever we knew.
    return cached?.version;
  }
}

/**
 * The gate the CLI is served.
 *
 * `min` and `latest` are the same number by design: an old install talks to a new
 * gateway, and updating it is cheaper than debugging the mismatch.
 */
export async function resolveLiveCliVersionInfo(
  env: NodeJS.ProcessEnv = process.env,
  deps: PublishedVersionDeps = {},
): Promise<CliVersionInfo> {
  const override = resolveCliVersionInfo(env);
  // A deliberate override wins over npm, in both directions.
  if (env.QRONOS_CLI_LATEST_VERSION) return override;

  const published = await fetchPublishedCliVersion(deps);
  if (!published) return override;
  return { min: published, latest: published };
}

/** For a log line or an admin screen: which number came from where. */
export function describeVersionSource(env: NodeJS.ProcessEnv = process.env): "override" | "npm" | "constant" {
  if (env.QRONOS_CLI_LATEST_VERSION) return "override";
  return cached ? "npm" : "constant";
}

/** The constant this build shipped with, for a fallback message. */
export const FALLBACK_LATEST_VERSION = CLI_LATEST_VERSION;
