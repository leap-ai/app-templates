# Security Policy

## Reporting a vulnerability

Do not open a public GitHub issue for a security vulnerability.

Use GitHub's **Report a vulnerability** button under the **Security** tab of this repository, or email `support@mail.tryleap.ai`.

## Production spend & key isolation guarantees

- **Server-only API key:** `LEAP_API_KEY` is read exclusively in Next.js Route Handlers and never exposed to client bundles.
- **Fail-closed Vercel guard:** On Vercel (`VERCEL=1`), live generation refuses to run unless Upstash Redis (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) or `APP_ACCESS_TOKEN` is configured, preventing ephemeral cold-start quota resets. Half-configured Redis is rejected everywhere.
- **Quote-first confirmation with HMAC tokens:** Every run calls `POST /v1/quotes` first, enforces `max(cost_usd, hold_usd) <= MAX_SINGLE_RUN_USD`, and binds `{ model, inputHash, costCents, visitorHash, exp }` into a 5-minute single-use HMAC-SHA256 token.
- **Atomic spend reservation & idempotent refunds:** An Upstash Redis Lua script atomically validates token non-replay, per-visitor daily run count, and global daily USD budget before creating a generation. `create` runs with `maxRetries: 0` (single attempt) and refunds ONLY definite uncharged create 4xx (`400, 401, 402, 403, 404, 422`) or terminal `failed`/`canceled` runs — using a single-refund guard per `generationId` and crediting the reservation's original UTC `dayKey`.
- **Safe proxied downloads:** Generated outputs are fetched through `GET /api/download` using HMAC-signed download tokens, `redirect: "manual"` with at most 1 validated HTTPS storage hop, zero API credentials forwarded, HTML refusal, and a 50 MiB streaming cap.
- **Self-hosted reverse proxies (non-Vercel):** On Vercel (`VERCEL=1`), the app hashes visitors from `x-vercel-forwarded-for` only. On self-hosted Node servers where `VERCEL` is not `1`, the app reads `x-real-ip` and `x-forwarded-for`. Configure your reverse proxy to overwrite those headers from untrusted clients. That stops visitors from a per-visitor quota reset. The global daily spend cap still bounds total spend.
