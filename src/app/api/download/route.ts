import { NextResponse } from "next/server";
import { DownloadError, fetchSafeDownload } from "@/lib/download-service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    const galleryUrl = url.searchParams.get("gallery");

    const file = await fetchSafeDownload({ token, galleryUrl });
    const inline = url.searchParams.get("inline") === "1";

    return new NextResponse(Buffer.from(file.bytes), {
      status: 200,
      headers: {
        "content-type": file.contentType,
        "content-disposition": `${inline ? "inline" : "attachment"}; filename="${file.filename}"`,
        "content-security-policy": "default-src 'none'; sandbox",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof DownloadError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Download failed." }, { status: 502 });
  }
}
