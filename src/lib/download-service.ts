import { GALLERY_URL_SET } from "./gallery.ts";
import { verifyDownloadToken } from "./limits.ts";

const ALLOWED_REDIRECT_SUFFIXES = [
  ".public.blob.vercel-storage.com",
  ".private.blob.vercel-storage.com",
  ".blob.vercel-storage.com",
  ".r2.cloudflarestorage.com",
  ".tryleap.ai",
];

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 50 MiB (covers images, audio, and 5s 1080p video)

const SAFE_MEDIA_MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "application/octet-stream": "bin",
};

export class DownloadError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "DownloadError";
    this.status = status;
  }
}

export function isAllowedUpstreamUrl(rawUrl: string, apiOrigin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.origin === apiOrigin) return true;
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_REDIRECT_SUFFIXES.some((s) => host.endsWith(s));
}

export async function fetchSafeDownload(params: {
  token?: string | null;
  galleryUrl?: string | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof globalThis.fetch;
  maxBytes?: number;
}): Promise<{ bytes: Uint8Array; contentType: string; filename: string }> {
  const env = params.env ?? process.env;
  const apiOrigin = new URL(env.LEAP_API_BASE_URL?.trim() || "https://api.tryleap.ai").origin;
  const fetchImpl = params.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const maxBytes = params.maxBytes ?? MAX_DOWNLOAD_BYTES;

  let targetUrl: string;
  let baseName: string;

  if (params.token) {
    let payload;
    try {
      payload = verifyDownloadToken(params.token, env);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid download token.";
      const status = msg.includes("signing secret is not configured") ? 503 : 401;
      throw new DownloadError(status, msg);
    }
    targetUrl = payload.url;
    baseName = payload.filename.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "leap-output";
  } else if (params.galleryUrl && GALLERY_URL_SET.has(params.galleryUrl)) {
    targetUrl = params.galleryUrl;
    baseName = "leap-sample";
  } else {
    throw new DownloadError(400, "Missing valid download token or gallery asset URL.");
  }

  if (!isAllowedUpstreamUrl(targetUrl, apiOrigin)) {
    throw new DownloadError(400, "Refused untrusted download URL.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Download timed out.")), 45_000);
  timer.unref?.();

  try {
    let response = await fetchImpl(targetUrl, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get("location");
      void response.body?.cancel().catch(() => {});
      if (!loc) {
        throw new DownloadError(502, "Upstream redirect missing Location header.");
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(loc, targetUrl);
      } catch {
        throw new DownloadError(502, "Malformed upstream redirect URL.");
      }
      if (!isAllowedUpstreamUrl(nextUrl.toString(), apiOrigin)) {
        throw new DownloadError(502, "Refused redirect to untrusted host.");
      }
      response = await fetchImpl(nextUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        void response.body?.cancel().catch(() => {});
        throw new DownloadError(502, "Refused second redirect during download.");
      }
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new DownloadError(502, `Upstream returned HTTP ${response.status}.`);
    }

    const contentType = (response.headers.get("content-type") ?? "application/octet-stream").split(";")[0]!.trim().toLowerCase();
    const ext = SAFE_MEDIA_MIME_TO_EXT[contentType];
    if (!ext) {
      void response.body?.cancel().catch(() => {});
      throw new DownloadError(502, `Refused unsupported media content-type "${contentType}".`);
    }

    const declaredLen = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      void response.body?.cancel().catch(() => {});
      throw new DownloadError(413, "File exceeds download size limit.");
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new DownloadError(413, "Stream exceeded download size limit.");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const buf = new Uint8Array(await response.arrayBuffer());
      total = buf.byteLength;
      if (total > maxBytes) {
        throw new DownloadError(413, "File exceeds download size limit.");
      }
      chunks.push(buf);
    }

    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      bytes: out,
      contentType,
      filename: `${baseName}.${ext}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
