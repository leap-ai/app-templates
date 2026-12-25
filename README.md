# Leap Next.js App Templates (`leap-ai/app-templates`)

Production-ready **Next.js 15 + React 19 + Tailwind CSS 4** multi-modal AI studio starter built on [`@leap-ai/sdk`](https://github.com/leap-ai/leap-js). Generate images, video clips, and natural speech with Leap's flagship models while keeping your API key strictly on the server and protecting your Leap credit balance on public deployments.

<p>
  <img src="https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/travel-clip-06.still.38f6cd7c.jpg" width="49%" alt="Swiss alpine lake generated with Leap" />
  <img src="https://gpdiatw6a9ifgvnx.public.blob.vercel-storage.com/media/drop/recipes-v2/product-photo-01.a860a3cc.jpg" width="49%" alt="Cobalt desk lamp studio product photo generated with Leap" />
</p>

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fleap-ai%2Fapp-templates&env=LEAP_API_KEY,APP_TOKEN_SECRET,UPSTASH_REDIS_REST_URL,UPSTASH_REDIS_REST_TOKEN&envDescription=Add%20your%20server-side%20Leap%20API%20key%20and%20Upstash%20Redis%20credentials%20for%20durable%20per-visitor%20and%20daily%20spend%20caps.&envLink=https%3A%2F%2Fapp.tryleap.ai%2Fgo%2Fapi)

## Flagship models included

| Modality | Model | ID | Typical price |
| --- | --- | --- | --- |
| Image | **Nano Banana 3** (flagship) | `google/nano-banana-3` | `$0.15 / image` |
| Image | **FLUX 3.1 Image** (fast flagship) | `black-forest-labs/flux-3.1-image` | `$0.06 / image` |
| Video | **Kling 4.0** (flagship, 5s) | `kling/kling-4.0` | `$0.46 / second` |
| Video | **Veo 3.1 Fast** (lower-cost, 4s silent) | `google/veo-3.1-fast` | `$0.20 / second` |
| Speech | **Eleven v4** (flagship voice) | `elevenlabs/eleven-v4` | `$0.00016 / char` |

## Built for safe public deployments

- **Works out of the box with zero key ($0):** Includes 8 saved Leap image and video showcase outputs so you can run the app, load prompts, and test downloads before adding `LEAP_API_KEY`.
- **Server-only API key:** `LEAP_API_KEY` stays inside Next.js Route Handlers and is never bundled into the browser.
- **Fail-closed Vercel spend guard:** On Vercel (`VERCEL=1`), live generation stays paused unless you configure **Upstash Redis** (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`) or `APP_ACCESS_TOKEN`, so serverless cold starts cannot reset visitor quotas or daily USD caps.
- **Quote-first HMAC confirmation:** Every run calls `POST /v1/quotes` first, enforces `MAX_SINGLE_RUN_USD`, and binds the exact model, input hash, cost, and visitor into a 5-minute single-use HMAC-SHA256 token.
- **Single-attempt create + idempotent refunds:** Uses a dedicated `maxRetries: 0` SDK client for `POST /v1/generations` and refunds quota/budget at most once per run — only on definite uncharged 4xx errors (`400, 401, 402, 403, 404, 422`) or terminal `failed`/`canceled` runs, credited back to the original UTC day.
- **Async video polling:** Long-running video jobs (`kling/kling-4.0`, `google/veo-3.1-fast`) return an HMAC-signed `pollToken` and poll `GET /api/generations/[id]` cleanly without hitting serverless function timeouts.
- **Safe proxied downloads:** `GET /api/download` validates signed download tokens, enforces a strict media MIME allowlist (blocking HTML and SVG), follows at most 1 validated HTTPS redirect without forwarding credentials, and caps streams at 50 MiB. *(Note: standard Vercel serverless responses cap at 4.5 MB; for large 1080p video clips on Vercel, stream directly from signed storage or deploy on a host without a 4.5 MB response ceiling.)*
- **Self-hosted reverse proxies:** Outside Vercel (`VERCEL` not set to `1`), this app reads `x-real-ip` and `x-forwarded-for` to hash each visitor. Put the server behind a trusted reverse proxy that overwrites those headers. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for shared limits across restarts.

## Add individual blocks with shadcn

You can copy single spend-safe modules and UI blocks into a Next.js project with the `shadcn` CLI.

```sh
# List the four registry items
npx shadcn@latest list leap-ai/app-templates

# Install spend guards (fail-closed Vercel check, BigInt math, HMAC tokens, Upstash Lua)
npx shadcn@latest add leap-ai/app-templates/leap-spend-guards

# Install the 1-hop HTTPS media downloader
npx shadcn@latest add leap-ai/app-templates/leap-safe-download

# Install the flagship model picker or quote confirmation panel
npx shadcn@latest add leap-ai/app-templates/leap-model-picker
npx shadcn@latest add leap-ai/app-templates/leap-quote-confirm
```

## Run locally

Requires Node.js 22.6 or later (for built-in TypeScript test stripping).

```sh
git clone https://github.com/leap-ai/app-templates.git
cd app-templates
cp .env.example .env.local
npm ci
npm run dev
```

*(Note: on npm 12, run `npm ci --allow-remote=root` until `@leap-ai/sdk` is published to npm.)*

Open `http://localhost:3000`. The studio opens in **Showcase Mode ($0)** immediately. Add `LEAP_API_KEY` from [app.tryleap.ai/go/api](https://app.tryleap.ai/go/api?utm_source=github&utm_medium=referral&utm_campaign=app_templates&utm_content=readme_key) to `.env.local` to enable live quotes and generations locally.

## Checks and tests

```sh
npm run check
```

Runs strict TypeScript checking (`tsc --noEmit`), security & route tests (`node --test`), and a full production `next build`.

## Related Leap repositories

- [Leap TypeScript SDK (`@leap-ai/sdk`)](https://github.com/leap-ai/leap-js) · [Leap Python SDK (`leap-ai`)](https://github.com/leap-ai/leap-python)
- [Leap CLI (`@leap-ai/cli`)](https://github.com/leap-ai/cli) · [Homebrew tap](https://github.com/leap-ai/homebrew-tap)
- [Leap Agent Skills (Claude Code, Codex, Cursor)](https://github.com/leap-ai/skills)
- [Wallpapers AI (Next.js wallpaper studio)](https://github.com/leap-ai/wallpapers-ai)
- [Ambience (Manifest V3 Chrome extension)](https://github.com/leap-ai/ambience)
- [All Leap GitHub examples](https://www.tryleap.ai/docs/examples/github?utm_source=github&utm_medium=referral&utm_campaign=app_templates&utm_content=readme_examples)
- [Leap (tryleap.ai)](https://www.tryleap.ai?utm_source=github&utm_medium=referral&utm_campaign=app_templates&utm_content=readme_home) · [Leap API documentation](https://www.tryleap.ai/docs?utm_source=github&utm_medium=referral&utm_campaign=app_templates&utm_content=readme_docs) · [Security policy](SECURITY.md) · [MIT License](LICENSE)
