import { NextResponse } from "next/server";
import { assertAccessToken, assertSameOrigin, getClientIp, HttpGuardError, readJsonBodyBounded } from "@/lib/http-guards";
import { hashVisitor } from "@/lib/limits";
import { quoteStudioRun, StudioServiceError } from "@/lib/studio-service";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    assertAccessToken(request);
    const body = await readJsonBodyBounded(request);
    const visitorHash = hashVisitor(getClientIp(request));

    const quote = await quoteStudioRun({ body, visitorHash });
    return NextResponse.json(quote);
  } catch (err) {
    if (err instanceof HttpGuardError || err instanceof StudioServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Could not check price quote." }, { status: 500 });
  }
}
