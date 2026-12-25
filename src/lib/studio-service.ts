import { Leap, LeapError, type Generation } from "@leap-ai/sdk";
import {
  createDownloadToken,
  createPollToken,
  createQuoteToken,
  formatCentsUsd,
  getDefaultLimitStore,
  getSpendLimitsConfig,
  getUtcDayKey,
  hashObject,
  parseUsdToCentsCeil,
  validateDeploymentSpendGuard,
  verifyPollToken,
  verifyQuoteToken,
  type LimitStore,
} from "./limits.ts";
import { validateStudioRequest } from "./models.ts";

export const DEFINITE_UNCHARGED_CREATE_STATUSES = new Set([400, 401, 402, 403, 404, 422]);

export class StudioServiceError extends Error {
  readonly status: number;
  readonly generationId?: string;
  constructor(status: number, message: string, generationId?: string) {
    super(message);
    this.name = "StudioServiceError";
    this.status = status;
    this.generationId = generationId;
  }
}

function createLeapClients(env: Record<string, string | undefined>, fetchImpl?: typeof globalThis.fetch) {
  const apiKey = env.LEAP_API_KEY?.trim();
  if (!apiKey) {
    throw new StudioServiceError(503, "LEAP_API_KEY is not configured on the server.");
  }
  const baseUrl = env.LEAP_API_BASE_URL?.trim() || undefined;
  return {
    // Single-attempt create client: prevents ambiguous retries from disguising a billed run as 429.
    createClient: new Leap({ apiKey, baseUrl, fetch: fetchImpl, maxRetries: 0, timeoutMs: 65_000 }),
    // Read/quote/poll client (single attempt on poll keeps worst-case latency inside maxDuration)
    readClient: new Leap({ apiKey, baseUrl, fetch: fetchImpl, maxRetries: 0, timeoutMs: 25_000 }),
  };
}

function buildOutputResponse(generation: Generation, modelId: string, env: Record<string, string | undefined>) {
  const first = generation.output?.[0];
  if (!first?.url) {
    return null;
  }
  const downloadToken = createDownloadToken(
    {
      url: first.url,
      filename: `${generation.id}`,
    },
    env,
  );
  return {
    id: generation.id,
    modelId,
    status: generation.status,
    costUsd: generation.usage?.cost_usd ?? null,
    downloadUrl: `/api/download?token=${encodeURIComponent(downloadToken)}`,
  };
}

export async function quoteStudioRun(params: {
  body: Record<string, unknown>;
  visitorHash: string;
  env?: Record<string, string | undefined>;
  store?: LimitStore;
  fetchImpl?: typeof globalThis.fetch;
}) {
  const env = params.env ?? process.env;
  const guard = validateDeploymentSpendGuard(env);
  if (!guard.generationEnabled) {
    throw new StudioServiceError(503, guard.disabledReason ?? "Live generation is disabled.");
  }

  const store = params.store ?? getDefaultLimitStore(env);
  if (store.checkQuoteRate) {
    try {
      const rate = await store.checkQuoteRate({ visitorHash: params.visitorHash, maxPerMinute: 20 });
      if (!rate.allowed) {
        throw new StudioServiceError(429, "Too many price checks. Wait a minute and try again.");
      }
    } catch (err) {
      if (err instanceof StudioServiceError) throw err;
      throw new StudioServiceError(503, "Rate limit store is temporarily unavailable.");
    }
  }

  let validated;
  try {
    validated = validateStudioRequest(params.body);
  } catch (err) {
    throw new StudioServiceError(400, err instanceof Error ? err.message : "Invalid input.");
  }

  const { readClient } = createLeapClients(env, params.fetchImpl);
  let quote;
  try {
    quote = await readClient.quotes.create({
      model: validated.model.id,
      input: validated.leapInput,
    });
  } catch (err) {
    if (err instanceof LeapError) {
      throw new StudioServiceError(err.status >= 400 && err.status < 500 ? err.status : 502, err.message);
    }
    throw new StudioServiceError(502, "Could not fetch price quote from Leap.");
  }

  const costCents = parseUsdToCentsCeil(quote.cost_usd);
  const holdCents = quote.hold_usd ? parseUsdToCentsCeil(quote.hold_usd) : costCents;
  const reservedCents = Math.max(costCents, holdCents);

  const limits = getSpendLimitsConfig(env);
  if (reservedCents > limits.maxSingleRunCents) {
    const label = holdCents > costCents ? `Temporary hold ($${formatCentsUsd(holdCents)} USD)` : `Quoted price ($${quote.cost_usd} USD)`;
    throw new StudioServiceError(
      400,
      `${label} exceeds this deployment's per-run cap of $${limits.maxSingleRunUsd} USD.`,
    );
  }

  const inputHash = hashObject(validated.leapInput);
  const quoteToken = createQuoteToken(
    {
      modelId: validated.model.id,
      inputHash,
      costUsd: quote.cost_usd,
      holdUsd: quote.hold_usd ?? quote.cost_usd,
      reservedCents,
      visitorHash: params.visitorHash,
    },
    env,
  );

  return {
    modelId: validated.model.id,
    modality: validated.model.modality,
    costUsd: quote.cost_usd,
    holdUsd: quote.hold_usd ?? quote.cost_usd,
    quoteToken,
  };
}

export async function startStudioGeneration(params: {
  body: Record<string, unknown>;
  visitorHash: string;
  env?: Record<string, string | undefined>;
  store?: LimitStore;
  fetchImpl?: typeof globalThis.fetch;
  now?: Date;
}) {
  const env = params.env ?? process.env;
  const guard = validateDeploymentSpendGuard(env);
  if (!guard.generationEnabled) {
    throw new StudioServiceError(503, guard.disabledReason ?? "Live generation is disabled.");
  }

  const rawToken = typeof params.body.quoteToken === "string" ? params.body.quoteToken.trim() : "";
  if (!rawToken) {
    throw new StudioServiceError(400, "A fresh price quote is required before generating.");
  }

  let validated;
  try {
    validated = validateStudioRequest(params.body);
  } catch (err) {
    throw new StudioServiceError(400, err instanceof Error ? err.message : "Invalid input.");
  }

  let quotePayload;
  try {
    quotePayload = verifyQuoteToken(rawToken, env);
  } catch (err) {
    throw new StudioServiceError(400, err instanceof Error ? err.message : "Invalid quote token.");
  }

  const inputHash = hashObject(validated.leapInput);
  if (
    quotePayload.visitorHash !== params.visitorHash ||
    quotePayload.modelId !== validated.model.id ||
    quotePayload.inputHash !== inputHash
  ) {
    throw new StudioServiceError(400, "Quote token does not match this request. Check the price again.");
  }

  const limits = getSpendLimitsConfig(env);
  if (quotePayload.reservedCents > limits.maxSingleRunCents) {
    throw new StudioServiceError(400, "Quoted price exceeds single-run spend limit.");
  }

  const store = params.store ?? getDefaultLimitStore(env);
  const dayKey = getUtcDayKey(params.now);
  let reservation;
  try {
    reservation = await store.reserve({
      tokenId: quotePayload.jti,
      visitorHash: params.visitorHash,
      dayKey,
      costCents: quotePayload.reservedCents,
      maxVisitorRuns: limits.perVisitorDailyRuns,
      maxDailyCents: limits.dailySpendCapCents,
    });
  } catch {
    throw new StudioServiceError(503, "Spend limit store is temporarily unavailable. No credit was spent.");
  }

  if (!reservation.allowed) {
    if (reservation.reason === "replayed_quote") {
      throw new StudioServiceError(409, "This price quote was already used. Request a fresh quote.");
    }
    if (reservation.reason === "visitor_quota") {
      throw new StudioServiceError(429, `Daily limit reached (${limits.perVisitorDailyRuns} runs per visitor). Try again tomorrow.`);
    }
    throw new StudioServiceError(429, "This deployment's daily spend cap has been reached. Try again tomorrow.");
  }

  const { createClient } = createLeapClients(env, params.fetchImpl);
  // Fast image/audio runs wait up to 45s inline; video runs return promptly for async polling.
  const waitSeconds = validated.model.modality === "video" ? 10 : 45;
  const createTimeoutMs = waitSeconds * 1000 + 15_000;

  let generation: Generation;
  try {
    generation = await createClient.generations.create(
      {
        model: validated.model.id,
        input: validated.leapInput,
      },
      {
        idempotencyKey: quotePayload.jti,
        waitSeconds,
        timeoutMs: createTimeoutMs,
      },
    );
  } catch (err) {
    if (err instanceof LeapError && DEFINITE_UNCHARGED_CREATE_STATUSES.has(err.status)) {
      await store
        .refundOnce({
          refundKey: `create:${quotePayload.jti}`,
          visitorHash: params.visitorHash,
          dayKey,
          costCents: quotePayload.reservedCents,
        })
        .catch(() => {});
      throw new StudioServiceError(err.status, err.message);
    }
    // Ambiguous create error (408/409/429/5xx/network/timeout): never refund because Leap may have accepted the run.
    throw new StudioServiceError(
      504,
      err instanceof Error
        ? `Generation request did not confirm cleanly (${err.message}). Check your Leap dashboard before retrying.`
        : "Generation request timed out before confirmation.",
    );
  }

  if (generation.status === "failed" || generation.status === "canceled") {
    await store
      .refundOnce({
        refundKey: `gen:${generation.id}`,
        visitorHash: params.visitorHash,
        dayKey,
        costCents: quotePayload.reservedCents,
      })
      .catch(() => {});
    throw new StudioServiceError(
      502,
      `${generation.error?.message ?? "Generation failed."} Failed runs on Leap cost $0 and your quota was restored.`,
      generation.id,
    );
  }

  if (generation.status === "succeeded") {
    const result = buildOutputResponse(generation, validated.model.id, env);
    if (!result) {
      throw new StudioServiceError(502, "Generation finished without a downloadable output URL.", generation.id);
    }
    return {
      status: "succeeded" as const,
      modality: validated.model.modality,
      remainingVisitorRuns: reservation.remainingVisitorRuns,
      result,
    };
  }

  // Still queued or running (typical for Kling 4.0 / Veo 3.1 Fast): return signed pollToken bound to visitor & dayKey.
  const pollToken = createPollToken(
    {
      generationId: generation.id,
      modelId: validated.model.id,
      visitorHash: params.visitorHash,
      dayKey,
      reservedCents: quotePayload.reservedCents,
    },
    env,
  );

  return {
    status: generation.status as "queued" | "running",
    generationId: generation.id,
    modelId: validated.model.id,
    modality: validated.model.modality,
    remainingVisitorRuns: reservation.remainingVisitorRuns,
    pollToken,
  };
}

export async function pollStudioGeneration(params: {
  generationId: string;
  pollToken: string;
  visitorHash: string;
  env?: Record<string, string | undefined>;
  store?: LimitStore;
  fetchImpl?: typeof globalThis.fetch;
}) {
  const env = params.env ?? process.env;
  let tokenPayload;
  try {
    tokenPayload = verifyPollToken(params.pollToken, env);
  } catch (err) {
    throw new StudioServiceError(401, err instanceof Error ? err.message : "Invalid poll token.");
  }

  if (tokenPayload.generationId !== params.generationId || tokenPayload.visitorHash !== params.visitorHash) {
    throw new StudioServiceError(403, "Poll token does not match this generation or visitor.");
  }

  const { readClient } = createLeapClients(env, params.fetchImpl);
  let generation: Generation;
  try {
    generation = await readClient.generations.retrieve(params.generationId, { waitSeconds: 10, timeoutMs: 25_000 });
  } catch (err) {
    // Polling errors NEVER refund because the generation may still succeed on Leap.
    throw new StudioServiceError(502, err instanceof Error ? err.message : "Failed to check generation status.");
  }

  if (generation.status === "failed" || generation.status === "canceled") {
    const store = params.store ?? getDefaultLimitStore(env);
    await store
      .refundOnce({
        refundKey: `gen:${generation.id}`,
        visitorHash: tokenPayload.visitorHash,
        dayKey: tokenPayload.dayKey,
        costCents: tokenPayload.reservedCents,
      })
      .catch(() => {});

    return {
      status: generation.status,
      generationId: generation.id,
      error: `${generation.error?.message ?? "Generation failed."} Failed runs on Leap cost $0 and your quota was restored.`,
    };
  }

  if (generation.status === "succeeded") {
    const result = buildOutputResponse(generation, tokenPayload.modelId, env);
    if (!result) {
      throw new StudioServiceError(502, "Generation finished without an output URL.", generation.id);
    }
    return {
      status: "succeeded" as const,
      generationId: generation.id,
      result,
    };
  }

  return {
    status: generation.status,
    generationId: generation.id,
  };
}
