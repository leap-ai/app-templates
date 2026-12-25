import crypto from "node:crypto";

const MAX_JSON_BODY_BYTES = 8 * 1024; // 8 KiB

export class HttpGuardError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpGuardError";
    this.status = status;
  }
}

/**
 * Stream-read and parse a JSON body while cancelling immediately if it exceeds maxBytes.
 */
export async function readJsonBodyBounded<T = Record<string, unknown>>(
  request: Request,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<T> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpGuardError(413, `Request body exceeds ${maxBytes} bytes.`);
  }

  const reader = request.body?.getReader();
  if (!reader) {
    throw new HttpGuardError(400, "Missing JSON request body.");
  }

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpGuardError(413, `Request body exceeds ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(combined);
  } catch {
    throw new HttpGuardError(400, "Request body must be valid UTF-8.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpGuardError(400, "Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpGuardError(400, "Request body must be a JSON object.");
  }
  return parsed as T;
}

/**
 * Enforce same-origin browser requests on state-changing POST endpoints.
 */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  if (!origin) return;

  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (!host) {
    throw new HttpGuardError(403, "Cross-origin request refused.");
  }

  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new HttpGuardError(403, "Invalid Origin header.");
  }

  const expectedHost = host.split(",")[0]?.trim().toLowerCase();
  if (originUrl.host.toLowerCase() !== expectedHost) {
    throw new HttpGuardError(403, "Cross-origin request refused.");
  }
}

/**
 * Timing-safe check for optional APP_ACCESS_TOKEN gate.
 */
export function assertAccessToken(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): void {
  const expected = env.APP_ACCESS_TOKEN?.trim();
  if (!expected) return;

  const provided = request.headers.get("x-app-access-token")?.trim() ?? "";
  const expectedHash = crypto.createHash("sha256").update(expected).digest();
  const providedHash = crypto.createHash("sha256").update(provided).digest();
  if (!provided || !crypto.timingSafeEqual(expectedHash, providedHash)) {
    throw new HttpGuardError(401, "Valid access token required to run live generations.");
  }
}

/**
 * Resolve visitor IP safely: trust x-vercel-forwarded-for ONLY when actually running on Vercel.
 */
export function getClientIp(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): string {
  if (env.VERCEL === "1") {
    const vercelIp = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
    if (vercelIp) return vercelIp;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "127.0.0.1";
}
