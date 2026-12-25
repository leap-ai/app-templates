import crypto from "node:crypto";

export interface SpendGuardStatus {
  generationEnabled: boolean;
  hasApiKey: boolean;
  hasRedis: boolean;
  hasAccessToken: boolean;
  disabledReason: string | null;
  dailySpendCapUsd: string;
  perVisitorDailyRuns: number;
  maxSingleRunUsd: string;
}

export interface ReservationResult {
  allowed: boolean;
  reason?: "replayed_quote" | "visitor_quota" | "daily_spend_cap";
  dayKey: string;
  remainingVisitorRuns: number;
}

export interface LimitStore {
  checkQuoteRate?(params: { visitorHash: string; maxPerMinute: number }): Promise<{ allowed: boolean }>;
  reserve(params: {
    tokenId: string;
    visitorHash: string;
    dayKey: string;
    costCents: number;
    maxVisitorRuns: number;
    maxDailyCents: number;
  }): Promise<ReservationResult>;
  refundOnce(params: {
    refundKey: string;
    visitorHash: string;
    dayKey: string;
    costCents: number;
  }): Promise<{ refunded: boolean }>;
}

const USD_PATTERN = /^\d+(?:\.\d{1,9})?$/;

/**
 * Parse a non-negative USD decimal string into rounded-up integer cents (exact BigInt math, zero float drift).
 * Rounding up to whole cents ensures spend caps can never under-count sub-cent costs.
 */
export function parseUsdToCentsCeil(raw: string | number): number {
  const str = typeof raw === "number" ? (Number.isFinite(raw) ? raw.toFixed(9).replace(/\.?0+$/, "") : "") : String(raw).trim();
  if (!str || !USD_PATTERN.test(str)) {
    throw new Error(`Invalid USD amount: "${raw}".`);
  }
  const [whole = "0", frac = ""] = str.split(".");
  const nano = BigInt(whole) * 1_000_000_000n + BigInt(frac.padEnd(9, "0"));
  // 1 cent = 10_000_000 nano-dollars; ceil division
  const cents = (nano + 9_999_999n) / 10_000_000n;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("USD amount out of range.");
  }
  return Number(cents);
}

export function formatCentsUsd(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function getUtcDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function parsePositiveFloatEnv(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const num = Number(raw.trim());
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const num = Number(raw.trim());
  return Number.isInteger(num) && num > 0 ? num : fallback;
}

export function getSpendLimitsConfig(env: Record<string, string | undefined> = process.env) {
  const dailySpendCapUsd = parsePositiveFloatEnv(env.DAILY_SPEND_CAP_USD, 5.0);
  const perVisitorDailyRuns = parsePositiveIntEnv(env.PER_VISITOR_DAILY_RUNS, 3);
  const maxSingleRunUsd = parsePositiveFloatEnv(env.MAX_SINGLE_RUN_USD, 2.5);
  return {
    dailySpendCapCents: Math.max(1, Math.round(dailySpendCapUsd * 100)),
    dailySpendCapUsd: dailySpendCapUsd.toFixed(2),
    perVisitorDailyRuns,
    maxSingleRunCents: Math.max(1, Math.round(maxSingleRunUsd * 100)),
    maxSingleRunUsd: maxSingleRunUsd.toFixed(2),
  };
}

/**
 * Fail-closed deployment spend guard:
 * - Half-configured Upstash Redis is ALWAYS rejected (never silently falls back to memory).
 * - On Vercel (VERCEL=1), refuses live generation unless Upstash Redis OR APP_ACCESS_TOKEN is configured.
 */
export function validateDeploymentSpendGuard(
  env: Record<string, string | undefined> = process.env,
): SpendGuardStatus {
  const cfg = getSpendLimitsConfig(env);
  const hasApiKey = Boolean(env.LEAP_API_KEY?.trim());
  const redisUrl = env.UPSTASH_REDIS_REST_URL?.trim() ?? "";
  const redisToken = env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? "";
  const hasRedis = Boolean(redisUrl && redisToken);
  const halfRedis = Boolean(redisUrl) !== Boolean(redisToken);
  const hasAccessToken = Boolean(env.APP_ACCESS_TOKEN?.trim());

  if (!hasApiKey) {
    return {
      generationEnabled: false,
      hasApiKey,
      hasRedis,
      hasAccessToken,
      disabledReason: "Showcase Mode active: set LEAP_API_KEY on the server to enable live generations.",
      ...cfg,
    };
  }

  if (halfRedis) {
    return {
      generationEnabled: false,
      hasApiKey,
      hasRedis: false,
      hasAccessToken,
      disabledReason:
        "Incomplete Upstash Redis configuration: set both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.",
      ...cfg,
    };
  }

  if (env.VERCEL === "1" && !hasRedis && !hasAccessToken) {
    return {
      generationEnabled: false,
      hasApiKey,
      hasRedis,
      hasAccessToken,
      disabledReason:
        "Live generation is paused on Vercel until Upstash Redis (UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN) or APP_ACCESS_TOKEN is set so serverless cold starts cannot reset daily spend limits.",
      ...cfg,
    };
  }

  return {
    generationEnabled: true,
    hasApiKey,
    hasRedis,
    hasAccessToken,
    disabledReason: null,
    ...cfg,
  };
}

export function hasSigningSecret(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.APP_TOKEN_SECRET?.trim() || env.LEAP_API_KEY?.trim());
}

function getSigningKey(env: Record<string, string | undefined> = process.env): Buffer {
  const explicit = env.APP_TOKEN_SECRET?.trim();
  if (explicit) {
    return crypto.createHash("sha256").update(`leap-app-templates:v1:${explicit}`).digest();
  }
  const apiKey = env.LEAP_API_KEY?.trim();
  if (apiKey) {
    // Deterministic cross-instance HMAC derivation (never exposes LEAP_API_KEY)
    return crypto.createHmac("sha256", apiKey).update("leap-app-templates:v1:token-signing").digest();
  }
  throw new Error("Server signing secret is not configured (set APP_TOKEN_SECRET or LEAP_API_KEY).");
}

export function hashVisitor(ip: string, env: Record<string, string | undefined> = process.env): string {
  const key = hasSigningSecret(env)
    ? getSigningKey(env)
    : crypto.createHash("sha256").update("leap-app-templates:v1:visitor-hash-fallback").digest();
  return crypto.createHmac("sha256", key).update(`visitor:${ip}`).digest("hex").slice(0, 24);
}

function canonicalizeValue(value: unknown): unknown {
  if (value && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonicalizeValue((value as { toJSON: () => unknown }).toJSON());
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === "object") {
    const out = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const propVal = (value as Record<string, unknown>)[key];
      if (propVal !== undefined) {
        out[key] = canonicalizeValue(propVal);
      }
    }
    return out;
  }
  return value;
}

export function hashObject(obj: unknown): string {
  const canonical = JSON.stringify(canonicalizeValue(obj)) ?? "undefined";
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 24);
}

function signPayload<T extends object>(payload: T, env: Record<string, string | undefined> = process.env): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningKey(env)).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyPayload<T extends { exp: number }>(
  token: string,
  env: Record<string, string | undefined> = process.env,
): T {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error("Invalid signed token format.");
  }
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", getSigningKey(env)).update(encoded).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error("Invalid token signature.");
  }
  let parsed: T;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as T;
  } catch {
    throw new Error("Corrupted token payload.");
  }
  if (!parsed || typeof parsed.exp !== "number" || Date.now() > parsed.exp) {
    throw new Error("Token has expired.");
  }
  return parsed;
}

export interface QuoteTokenPayload {
  kind: "quote";
  jti: string;
  modelId: string;
  inputHash: string;
  costUsd: string;
  holdUsd: string;
  reservedCents: number;
  visitorHash: string;
  exp: number;
}

export interface PollTokenPayload {
  kind: "poll";
  generationId: string;
  modelId: string;
  visitorHash: string;
  dayKey: string;
  reservedCents: number;
  exp: number;
}

export interface DownloadTokenPayload {
  kind: "download";
  url: string;
  filename: string;
  exp: number;
}

export function createQuoteToken(
  data: Omit<QuoteTokenPayload, "kind" | "jti" | "exp">,
  env: Record<string, string | undefined> = process.env,
): string {
  return signPayload<QuoteTokenPayload>(
    {
      kind: "quote",
      jti: crypto.randomUUID(),
      ...data,
      exp: Date.now() + 5 * 60 * 1000,
    },
    env,
  );
}

export function verifyQuoteToken(
  token: string,
  env: Record<string, string | undefined> = process.env,
): QuoteTokenPayload {
  let payload: QuoteTokenPayload;
  try {
    payload = verifyPayload<QuoteTokenPayload>(token, env);
  } catch (err) {
    if (err instanceof Error && err.message === "Token has expired.") {
      throw new Error("Price quote has expired. Request a fresh price quote.");
    }
    throw err;
  }
  if (payload.kind !== "quote" || !payload.jti) {
    throw new Error("Invalid quote token.");
  }
  return payload;
}

export function createPollToken(
  data: Omit<PollTokenPayload, "kind" | "exp">,
  env: Record<string, string | undefined> = process.env,
): string {
  return signPayload<PollTokenPayload>(
    {
      kind: "poll",
      ...data,
      exp: Date.now() + 30 * 60 * 1000,
    },
    env,
  );
}

export function verifyPollToken(
  token: string,
  env: Record<string, string | undefined> = process.env,
): PollTokenPayload {
  const payload = verifyPayload<PollTokenPayload>(token, env);
  if (payload.kind !== "poll" || !payload.generationId) {
    throw new Error("Invalid poll token.");
  }
  return payload;
}

export function createDownloadToken(
  data: Omit<DownloadTokenPayload, "kind" | "exp">,
  env: Record<string, string | undefined> = process.env,
): string {
  return signPayload<DownloadTokenPayload>(
    {
      kind: "download",
      ...data,
      exp: Date.now() + 60 * 60 * 1000,
    },
    env,
  );
}

export function verifyDownloadToken(
  token: string,
  env: Record<string, string | undefined> = process.env,
): DownloadTokenPayload {
  const payload = verifyPayload<DownloadTokenPayload>(token, env);
  if (payload.kind !== "download" || !payload.url) {
    throw new Error("Invalid download token.");
  }
  return payload;
}

// Atomic Upstash Redis Lua script: single-use token replay check + visitor daily run cap + global daily spend cap
export const RESERVE_LUA = `
local replayKey = KEYS[1]
local visitorKey = KEYS[2]
local spendKey = KEYS[3]

local costCents = tonumber(ARGV[1])
local maxRuns = tonumber(ARGV[2])
local maxDailyCents = tonumber(ARGV[3])
local replayTtl = tonumber(ARGV[4])
local dayTtl = tonumber(ARGV[5])

if redis.call("EXISTS", replayKey) == 1 then
  return {0, "replayed_quote", 0}
end

local curRuns = tonumber(redis.call("GET", visitorKey) or "0")
if curRuns + 1 > maxRuns then
  return {0, "visitor_quota", 0}
end

local curSpend = tonumber(redis.call("GET", spendKey) or "0")
if curSpend + costCents > maxDailyCents then
  return {0, "daily_spend_cap", maxRuns - curRuns}
end

redis.call("SET", replayKey, "1", "EX", replayTtl)
local newRuns = redis.call("INCR", visitorKey)
if newRuns == 1 then
  redis.call("EXPIRE", visitorKey, dayTtl)
end

local newSpend = redis.call("INCRBY", spendKey, costCents)
if newSpend == costCents then
  redis.call("EXPIRE", spendKey, dayTtl)
end

return {1, "ok", maxRuns - newRuns}
`;

// Atomic single-refund Lua script keyed to the reservation's original dayKey and a unique refundKey
export const REFUND_ONCE_LUA = `
local refundMarkerKey = KEYS[1]
local visitorKey = KEYS[2]
local spendKey = KEYS[3]

local costCents = tonumber(ARGV[1])
local markerTtl = tonumber(ARGV[2])

local setOk = redis.call("SET", refundMarkerKey, "1", "NX", "EX", markerTtl)
if not setOk then
  return 0
end

local curRuns = tonumber(redis.call("GET", visitorKey) or "0")
if curRuns > 0 then
  redis.call("DECR", visitorKey)
end

local curSpend = tonumber(redis.call("GET", spendKey) or "0")
if curSpend >= costCents then
  redis.call("DECRBY", spendKey, costCents)
elseif curSpend > 0 then
  redis.call("SET", spendKey, "0", "KEEPTTL")
end

return 1
`;

// Per-visitor 60-second rate limit for free quote requests
export const QUOTE_RATE_LUA = `
local rateKey = KEYS[1]
local maxPerMin = tonumber(ARGV[1])
local cur = redis.call("INCR", rateKey)
if cur == 1 then
  redis.call("EXPIRE", rateKey, 60)
end
if cur > maxPerMin then
  return 0
end
return 1
`;

export function createUpstashLimitStore(
  redisUrl: string,
  redisToken: string,
  fetchImpl: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init),
): LimitStore {
  const base = redisUrl.replace(/\/+$/, "");

  async function evalLua(script: string, keys: string[], args: Array<string | number>): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("Upstash Redis timeout")), 10_000);
    timer.unref?.();
    try {
      const res = await fetchImpl(base, {
        method: "POST",
        headers: {
          authorization: `Bearer ${redisToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(["EVAL", script, String(keys.length), ...keys, ...args.map(String)]),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Upstash Redis returned HTTP ${res.status}.`);
      }
      const data = (await res.json()) as { result?: unknown; error?: string };
      if (data.error) {
        throw new Error(`Upstash Redis error: ${data.error}`);
      }
      return data.result;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async checkQuoteRate({ visitorHash, maxPerMinute }) {
      const bucket = Math.floor(Date.now() / 60_000);
      const res = await evalLua(QUOTE_RATE_LUA, [`leap:tpl:qr:${bucket}:${visitorHash}`], [maxPerMinute]);
      return { allowed: Number(res) === 1 };
    },

    async reserve({ tokenId, visitorHash, dayKey, costCents, maxVisitorRuns, maxDailyCents }) {
      const result = (await evalLua(
        RESERVE_LUA,
        [
          `leap:tpl:q:${tokenId}`,
          `leap:tpl:v:${dayKey}:${visitorHash}`,
          `leap:tpl:spend:${dayKey}`,
        ],
        [costCents, maxVisitorRuns, maxDailyCents, 600, 172_800],
      )) as [number, string, number];

      const [ok, reason, remaining] = result;
      if (ok === 1) {
        return { allowed: true, dayKey, remainingVisitorRuns: Math.max(0, Number(remaining)) };
      }
      return {
        allowed: false,
        reason: reason as ReservationResult["reason"],
        dayKey,
        remainingVisitorRuns: Math.max(0, Number(remaining)),
      };
    },

    async refundOnce({ refundKey, visitorHash, dayKey, costCents }) {
      const res = await evalLua(
        REFUND_ONCE_LUA,
        [
          `leap:tpl:ref:${refundKey}`,
          `leap:tpl:v:${dayKey}:${visitorHash}`,
          `leap:tpl:spend:${dayKey}`,
        ],
        [costCents, 172_800],
      );
      return { refunded: Number(res) === 1 };
    },
  };
}

export function createMemoryLimitStore(nowMs: () => number = () => Date.now()): LimitStore {
  const usedTokens = new Set<string>();
  const refundedKeys = new Set<string>();
  const visitorRuns = new Map<string, number>();
  const dailySpend = new Map<string, number>();
  const quoteRates = new Map<string, { bucket: number; count: number }>();
  const MAX_QUOTE_RATE_ENTRIES = 5000;
  let lastPrunedBucket = -1;

  return {
    async checkQuoteRate({ visitorHash, maxPerMinute }) {
      const bucket = Math.floor(nowMs() / 60_000);
      if (bucket > lastPrunedBucket) {
        for (const [entryKey, entry] of quoteRates) {
          if (entry.bucket < bucket) {
            quoteRates.delete(entryKey);
          }
        }
        lastPrunedBucket = bucket;
      }
      const key = `${bucket}:${visitorHash}`;
      const existing = quoteRates.get(key);
      if (existing) {
        // Refresh insertion order so active visitors stay pinned under LRU eviction
        quoteRates.delete(key);
      } else if (quoteRates.size >= MAX_QUOTE_RATE_ENTRIES) {
        const oldestKey = quoteRates.keys().next().value;
        if (oldestKey !== undefined) {
          quoteRates.delete(oldestKey);
        }
      }
      const next = (existing?.count ?? 0) + 1;
      quoteRates.set(key, { bucket, count: next });
      return { allowed: next <= maxPerMinute };
    },

    async reserve({ tokenId, visitorHash, dayKey, costCents, maxVisitorRuns, maxDailyCents }) {
      if (usedTokens.has(tokenId)) {
        return { allowed: false, reason: "replayed_quote", dayKey, remainingVisitorRuns: 0 };
      }
      const vKey = `${dayKey}:${visitorHash}`;
      const curRuns = visitorRuns.get(vKey) ?? 0;
      if (curRuns + 1 > maxVisitorRuns) {
        return { allowed: false, reason: "visitor_quota", dayKey, remainingVisitorRuns: 0 };
      }
      const curSpend = dailySpend.get(dayKey) ?? 0;
      if (curSpend + costCents > maxDailyCents) {
        return { allowed: false, reason: "daily_spend_cap", dayKey, remainingVisitorRuns: maxVisitorRuns - curRuns };
      }

      usedTokens.add(tokenId);
      const nextRuns = curRuns + 1;
      visitorRuns.set(vKey, nextRuns);
      dailySpend.set(dayKey, curSpend + costCents);
      return { allowed: true, dayKey, remainingVisitorRuns: Math.max(0, maxVisitorRuns - nextRuns) };
    },

    async refundOnce({ refundKey, visitorHash, dayKey, costCents }) {
      if (refundedKeys.has(refundKey)) {
        return { refunded: false };
      }
      refundedKeys.add(refundKey);
      const vKey = `${dayKey}:${visitorHash}`;
      const curRuns = visitorRuns.get(vKey) ?? 0;
      if (curRuns > 0) visitorRuns.set(vKey, curRuns - 1);
      const curSpend = dailySpend.get(dayKey) ?? 0;
      dailySpend.set(dayKey, Math.max(0, curSpend - costCents));
      return { refunded: true };
    },
  };
}

const globalMemoryStore = createMemoryLimitStore();

export function getDefaultLimitStore(env: Record<string, string | undefined> = process.env): LimitStore {
  const redisUrl = env.UPSTASH_REDIS_REST_URL?.trim();
  const redisToken = env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (redisUrl && redisToken) {
    return createUpstashLimitStore(redisUrl, redisToken);
  }
  return globalMemoryStore;
}
