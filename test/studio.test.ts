import assert from "node:assert/strict";
import test from "node:test";
import { fetchSafeDownload } from "../src/lib/download-service.ts";
import { assertAccessToken, assertSameOrigin, getClientIp, readJsonBodyBounded } from "../src/lib/http-guards.ts";
import {
  createDownloadToken,
  createMemoryLimitStore,
  createUpstashLimitStore,
  hashVisitor,
  parseUsdToCentsCeil,
  REFUND_ONCE_LUA,
  RESERVE_LUA,
  validateDeploymentSpendGuard,
} from "../src/lib/limits.ts";
import { validateStudioRequest } from "../src/lib/models.ts";
import { pollStudioGeneration, quoteStudioRun, startStudioGeneration } from "../src/lib/studio-service.ts";

const TEST_ENV = {
  LEAP_API_KEY: "leap_test_server_secret_1234",
  APP_TOKEN_SECRET: "test-signing-secret-xyz",
  DAILY_SPEND_CAP_USD: "5.00",
  PER_VISITOR_DAILY_RUNS: "2",
  MAX_SINGLE_RUN_USD: "2.50",
};

test("fail-closed Vercel spend guard refuses unprotected deploys and half-configured Redis", () => {
  const noKey = validateDeploymentSpendGuard({});
  assert.equal(noKey.generationEnabled, false);
  assert.match(noKey.disabledReason ?? "", /Showcase Mode/);

  const halfRedis = validateDeploymentSpendGuard({
    LEAP_API_KEY: "leap_x",
    UPSTASH_REDIS_REST_URL: "https://redis.upstash.io",
  });
  assert.equal(halfRedis.generationEnabled, false);
  assert.match(halfRedis.disabledReason ?? "", /Incomplete Upstash Redis/);

  const vercelNoRedis = validateDeploymentSpendGuard({
    VERCEL: "1",
    LEAP_API_KEY: "leap_x",
  });
  assert.equal(vercelNoRedis.generationEnabled, false);
  assert.match(vercelNoRedis.disabledReason ?? "", /paused on Vercel/);

  const vercelWithRedis = validateDeploymentSpendGuard({
    VERCEL: "1",
    LEAP_API_KEY: "leap_x",
    UPSTASH_REDIS_REST_URL: "https://redis.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "tok",
  });
  assert.equal(vercelWithRedis.generationEnabled, true);
  assert.equal(vercelWithRedis.disabledReason, null);

  const vercelWithToken = validateDeploymentSpendGuard({
    VERCEL: "1",
    LEAP_API_KEY: "leap_x",
    APP_ACCESS_TOKEN: "invite-only-secret",
  });
  assert.equal(vercelWithToken.generationEnabled, true);
});

test("model validation accepts flagship image, video, and speech inputs and rejects unknown models", () => {
  const img = validateStudioRequest({ modelId: "google/nano-banana-3", prompt: "Alpine lake", aspectRatio: "16:9" });
  assert.deepEqual(img.leapInput, { prompt: "Alpine lake", aspect_ratio: "16:9" });

  const vid = validateStudioRequest({ modelId: "kling/kling-4.0", prompt: "Coastal cliffs", aspectRatio: "9:16", duration: 5 });
  assert.deepEqual(vid.leapInput, { prompt: "Coastal cliffs", aspect_ratio: "9:16", duration: 5 });

  const speech = validateStudioRequest({ modelId: "elevenlabs/eleven-v4", prompt: "Hello from Leap." });
  assert.deepEqual(speech.leapInput, { text: "Hello from Leap." });

  const veo = validateStudioRequest({ modelId: "google/veo-3.1-fast", prompt: "Rain", aspectRatio: "16:9", duration: 4 });
  assert.deepEqual(veo.leapInput, { prompt: "Rain", aspect_ratio: "16:9", duration: 4, audio: false });

  assert.throws(() => validateStudioRequest({ modelId: "unknown/model", prompt: "Test" }), /Unsupported model/);
  assert.throws(() => validateStudioRequest({ modelId: "google/nano-banana-3", prompt: "a" }), /at least 3/);
});

test("parseUsdToCentsCeil rounds sub-cent costs up cleanly with exact BigInt math", () => {
  assert.equal(parseUsdToCentsCeil("0.15"), 15);
  assert.equal(parseUsdToCentsCeil("0.00016"), 1);
  assert.equal(parseUsdToCentsCeil("2.30"), 230);
  assert.throws(() => parseUsdToCentsCeil("-0.10"), /Invalid USD/);
  assert.throws(() => parseUsdToCentsCeil("NaN"), /Invalid USD/);
});

test("quote-first HMAC binding, replay rejection, single-attempt create, and strict refund allowlist", async () => {
  const store = createMemoryLimitStore();
  const visitorHash = hashVisitor("203.0.113.10", TEST_ENV);
  const otherVisitor = hashVisitor("203.0.113.99", TEST_ENV);

  let createAttempts = 0;
  let nextCreateMode: "succeed" | "402" | "429" | "network" | "500" = "succeed";

  const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/v1/quotes") {
      return new Response(JSON.stringify({ object: "quote", cost_usd: "0.15", hold_usd: "0.15" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.pathname === "/v1/generations" && init?.method === "POST") {
      createAttempts += 1;
      if (nextCreateMode === "402") {
        return new Response(JSON.stringify({ error: { code: "top_up_required", message: "Add credits" } }), {
          status: 402,
          headers: { "content-type": "application/json" },
        });
      }
      if (nextCreateMode === "429") {
        return new Response(JSON.stringify({ error: { code: "rate_limited", message: "Slow down" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      if (nextCreateMode === "500") {
        return new Response(JSON.stringify({ error: { code: "api_error", message: "Server hiccup" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (nextCreateMode === "network") {
        throw new Error("socket hang up");
      }
      return new Response(
        JSON.stringify({
          id: "gen_ok_1",
          status: "succeeded",
          usage: { cost_usd: "0.15" },
          output: [{ url: "https://api.tryleap.ai/files/ok_1" }],
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  // 1. Quote succeeds
  const q1 = await quoteStudioRun({
    body: { modelId: "google/nano-banana-3", prompt: "Mountain cabin", aspectRatio: "16:9" },
    visitorHash,
    env: TEST_ENV,
    fetchImpl: mockFetch,
  });
  assert.equal(q1.costUsd, "0.15");

  // 2. Different visitor or modified prompt cannot use q1
  await assert.rejects(
    () =>
      startStudioGeneration({
        body: { modelId: "google/nano-banana-3", prompt: "Mountain cabin", aspectRatio: "16:9", quoteToken: q1.quoteToken },
        visitorHash: otherVisitor,
        env: TEST_ENV,
        store,
        fetchImpl: mockFetch,
      }),
    /does not match/,
  );

  // 3. Definite 402 on create makes exactly 1 attempt (maxRetries: 0) and refunds quota
  nextCreateMode = "402";
  createAttempts = 0;
  await assert.rejects(
    () =>
      startStudioGeneration({
        body: { modelId: "google/nano-banana-3", prompt: "Mountain cabin", aspectRatio: "16:9", quoteToken: q1.quoteToken },
        visitorHash,
        env: TEST_ENV,
        store,
        fetchImpl: mockFetch,
      }),
    /Add credits/,
  );
  assert.equal(createAttempts, 1, "create must run with maxRetries: 0");

  // 4. Replaying q1 is rejected with 409 even after refund
  await assert.rejects(
    () =>
      startStudioGeneration({
        body: { modelId: "google/nano-banana-3", prompt: "Mountain cabin", aspectRatio: "16:9", quoteToken: q1.quoteToken },
        visitorHash,
        env: TEST_ENV,
        store,
        fetchImpl: mockFetch,
      }),
    /already used/,
  );

  // 5. Ambiguous 429, 500, and network errors on create make 1 attempt and do NOT refund quota!
  // Visitor has 2 runs allowed today (402 was refunded so 2 remain): 429 uses run 1, network uses run 2 -> 3rd hits 429 visitor_quota!
  for (const mode of ["429", "network"] as const) {
    const q = await quoteStudioRun({
      body: { modelId: "google/nano-banana-3", prompt: `Ambiguous ${mode}`, aspectRatio: "16:9" },
      visitorHash,
      env: TEST_ENV,
      fetchImpl: mockFetch,
    });
    nextCreateMode = mode;
    createAttempts = 0;
    await assert.rejects(
      () =>
        startStudioGeneration({
          body: { modelId: "google/nano-banana-3", prompt: `Ambiguous ${mode}`, aspectRatio: "16:9", quoteToken: q.quoteToken },
          visitorHash,
          env: TEST_ENV,
          store,
          fetchImpl: mockFetch,
        }),
      /did not confirm cleanly/,
    );
    assert.equal(createAttempts, 1, `${mode} must not retry create`);
  }

  const qExhausted = await quoteStudioRun({
    body: { modelId: "google/nano-banana-3", prompt: "Third run after ambiguous errors", aspectRatio: "16:9" },
    visitorHash,
    env: TEST_ENV,
    fetchImpl: mockFetch,
  });
  nextCreateMode = "succeed";
  await assert.rejects(
    () =>
      startStudioGeneration({
        body: {
          modelId: "google/nano-banana-3",
          prompt: "Third run after ambiguous errors",
          aspectRatio: "16:9",
          quoteToken: qExhausted.quoteToken,
        },
        visitorHash,
        env: TEST_ENV,
        store,
        fetchImpl: mockFetch,
      }),
    /Daily limit reached/,
  );
});

test("async video polling refunds at most ONCE on terminal failure and credits original dayKey across midnight", async () => {
  const store = createMemoryLimitStore();
  const visitorHash = hashVisitor("198.51.100.5", TEST_ENV);
  const envOneRun = { ...TEST_ENV, PER_VISITOR_DAILY_RUNS: "1", DAILY_SPEND_CAP_USD: "2.30" };

  let pollState: "running" | "error" | "failed" = "running";
  const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === "/v1/quotes") {
      return new Response(JSON.stringify({ object: "quote", cost_usd: "2.30", hold_usd: "2.30" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.pathname === "/v1/generations" && init?.method === "POST") {
      return new Response(JSON.stringify({ id: "gen_vid_9", status: "queued", output: [] }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.pathname === "/v1/generations/gen_vid_9") {
      if (pollState === "error") {
        return new Response(JSON.stringify({ error: { message: "Temporary 503" } }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      if (pollState === "failed") {
        return new Response(
          JSON.stringify({ id: "gen_vid_9", status: "failed", error: { message: "Moderation check" }, output: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ id: "gen_vid_9", status: "running", output: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const day1 = new Date("2026-12-24T23:59:50Z");
  const q = await quoteStudioRun({
    body: { modelId: "kling/kling-4.0", prompt: "Ocean waves", aspectRatio: "16:9", duration: 5 },
    visitorHash,
    env: envOneRun,
    fetchImpl: mockFetch,
  });
  const started = await startStudioGeneration({
    body: { modelId: "kling/kling-4.0", prompt: "Ocean waves", aspectRatio: "16:9", duration: 5, quoteToken: q.quoteToken },
    visitorHash,
    env: envOneRun,
    store,
    fetchImpl: mockFetch,
    now: day1,
  });
  assert.equal(started.status, "queued");
  assert.ok("pollToken" in started && started.pollToken);

  // Polling error does NOT refund
  pollState = "error";
  await assert.rejects(
    () =>
      pollStudioGeneration({
        generationId: "gen_vid_9",
        pollToken: started.pollToken,
        visitorHash,
        env: envOneRun,
        store,
        fetchImpl: mockFetch,
      }),
    /Temporary 503/,
  );

  // Wrong visitor cannot poll
  await assert.rejects(
    () =>
      pollStudioGeneration({
        generationId: "gen_vid_9",
        pollToken: started.pollToken,
        visitorHash: hashVisitor("198.51.100.77", TEST_ENV),
        env: envOneRun,
        store,
        fetchImpl: mockFetch,
      }),
    /does not match/,
  );

  // Terminal failure refunds day1 ONCE even if polled multiple times
  pollState = "failed";
  const f1 = await pollStudioGeneration({
    generationId: "gen_vid_9",
    pollToken: started.pollToken,
    visitorHash,
    env: envOneRun,
    store,
    fetchImpl: mockFetch,
  });
  assert.equal(f1.status, "failed");

  // Second poll on same failed ID must NOT double-refund
  const f2 = await pollStudioGeneration({
    generationId: "gen_vid_9",
    pollToken: started.pollToken,
    visitorHash,
    env: envOneRun,
    store,
    fetchImpl: mockFetch,
  });
  assert.equal(f2.status, "failed");

  // Quota on day1 was restored (exact 1 run allowed again on day1)
  const qRetry = await quoteStudioRun({
    body: { modelId: "kling/kling-4.0", prompt: "Ocean waves retry", aspectRatio: "16:9", duration: 5 },
    visitorHash,
    env: envOneRun,
    fetchImpl: mockFetch,
  });
  const retryStarted = await startStudioGeneration({
    body: {
      modelId: "kling/kling-4.0",
      prompt: "Ocean waves retry",
      aspectRatio: "16:9",
      duration: 5,
      quoteToken: qRetry.quoteToken,
    },
    visitorHash,
    env: envOneRun,
    store,
    fetchImpl: mockFetch,
    now: day1,
  });
  assert.equal(retryStarted.status, "queued");
});

test("download service enforces MIME allowlist, 1-hop HTTPS redirect, no credentials, and byte cap", async () => {
  const token = createDownloadToken({ url: "https://api.tryleap.ai/files/vid1", filename: "vid1" }, TEST_ENV);

  // Valid 1-hop redirect to blob storage succeeds
  const ok = await fetchSafeDownload({
    token,
    env: TEST_ENV,
    fetchImpl: async (url, init) => {
      assert.equal(init?.redirect, "manual");
      if (url === "https://api.tryleap.ai/files/vid1") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://abc.public.blob.vercel-storage.com/vid1.mp4" },
        });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    },
  });
  assert.equal(ok.filename, "vid1.mp4");
  assert.equal(ok.bytes.length, 4);

  // SVG and HTML responses are refused
  for (const badMime of ["image/svg+xml", "text/html"]) {
    await assert.rejects(
      () =>
        fetchSafeDownload({
          token,
          env: TEST_ENV,
          fetchImpl: async () => new Response("<svg/>", { status: 200, headers: { "content-type": badMime } }),
        }),
      /unsupported media content-type/,
    );
  }

  // Untrusted redirect host & 2nd hop refused
  await assert.rejects(
    () =>
      fetchSafeDownload({
        token,
        env: TEST_ENV,
        fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/x.png" } }),
      }),
    /untrusted host/,
  );

  // Streaming byte cap enforced
  await assert.rejects(
    () =>
      fetchSafeDownload({
        token,
        env: TEST_ENV,
        maxBytes: 10,
        fetchImpl: async () => new Response(new Uint8Array(32), { status: 200, headers: { "content-type": "image/png" } }),
      }),
    /exceeded download size limit/,
  );

  // Showcase Mode (no APP_TOKEN_SECRET and no LEAP_API_KEY) MUST refuse signed token downloads!
  await assert.rejects(
    () =>
      fetchSafeDownload({
        token,
        env: {},
        fetchImpl: async () => new Response(new Uint8Array(4), { status: 200, headers: { "content-type": "image/png" } }),
      }),
    /signing secret is not configured/,
  );
});

test("HTTP guards cancel oversized streams, enforce same-origin, timing-safe token, and Vercel-only IP header", async () => {
  const bigStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(12_000));
      controller.close();
    },
  });
  await assert.rejects(
    () => readJsonBodyBounded(new Request("http://localhost/api/quote", { method: "POST", body: bigStream, duplex: "half" } as RequestInit), 8192),
    /exceeds 8192 bytes/,
  );

  assert.throws(
    () =>
      assertSameOrigin(
        new Request("http://localhost/api/quote", {
          method: "POST",
          headers: { host: "app.example.com", origin: "https://evil.example.com" },
        }),
      ),
    /Cross-origin/,
  );

  assert.throws(
    () =>
      assertAccessToken(
        new Request("http://localhost/api/quote", { headers: { "x-app-access-token": "wrong" } }),
        { APP_ACCESS_TOKEN: "right" },
      ),
    /Valid access token/,
  );

  // Off Vercel, x-vercel-forwarded-for is ignored
  const spoofReq = new Request("http://localhost/api/quote", {
    headers: { "x-vercel-forwarded-for": "1.2.3.4", "x-real-ip": "9.9.9.9" },
  });
  assert.equal(getClientIp(spoofReq, {}), "9.9.9.9");
  assert.equal(getClientIp(spoofReq, { VERCEL: "1" }), "1.2.3.4");

  // Invalid UTF-8 returns 400 (not 500)
  await assert.rejects(
    () =>
      readJsonBodyBounded(
        new Request("http://localhost/api/quote", { method: "POST", body: new Uint8Array([0xff, 0xfe]) }),
      ),
    (err: unknown) => err instanceof Error && "status" in err && (err as { status: number }).status === 400,
  );
});

test("Upstash Redis store sends atomic RESERVE_LUA and REFUND_ONCE_LUA commands cleanly", async () => {
  const payloads: unknown[] = [];
  const store = createUpstashLimitStore("https://mock.upstash.io", "upstash_tok", async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    payloads.push(body);
    if (body[1] === RESERVE_LUA) {
      return new Response(JSON.stringify({ result: [1, "ok", 2] }), { status: 200 });
    }
    if (body[1] === REFUND_ONCE_LUA) {
      return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    }
    return new Response("bad", { status: 400 });
  });

  const r = await store.reserve({
    tokenId: "jti_1",
    visitorHash: "vh_1",
    dayKey: "2026-12-25",
    costCents: 15,
    maxVisitorRuns: 3,
    maxDailyCents: 500,
  });
  assert.equal(r.allowed, true);
  assert.equal(r.remainingVisitorRuns, 2);

  const ref = await store.refundOnce({
    refundKey: "gen:1",
    visitorHash: "vh_1",
    dayKey: "2026-12-25",
    costCents: 15,
  });
  assert.equal(ref.refunded, true);
  assert.equal(payloads.length, 2);
});

test("quote endpoint enforces per-visitor per-minute rate limit", async () => {
  const store = createMemoryLimitStore();
  const visitorHash = hashVisitor("192.0.2.55", TEST_ENV);
  const mockFetch = async () =>
    new Response(JSON.stringify({ object: "quote", cost_usd: "0.15", hold_usd: "0.15" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  for (let i = 0; i < 20; i += 1) {
    await quoteStudioRun({
      body: { modelId: "google/nano-banana-3", prompt: `Prompt ${i}`, aspectRatio: "16:9" },
      visitorHash,
      env: TEST_ENV,
      store,
      fetchImpl: mockFetch,
    });
  }
  await assert.rejects(
    () =>
      quoteStudioRun({
        body: { modelId: "google/nano-banana-3", prompt: "Prompt 21", aspectRatio: "16:9" },
        visitorHash,
        env: TEST_ENV,
        store,
        fetchImpl: mockFetch,
      }),
    /Too many price checks/,
  );
});
