import { NextResponse } from "next/server";
import { assertAccessToken, assertSameOrigin, getClientIp, HttpGuardError, readJsonBodyBounded } from "@/lib/http-guards";
import { hashVisitor } from "@/lib/limits";
import { startStudioGeneration, StudioServiceError } from "@/lib/studio-service";

export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    assertAccessToken(request);
    const body = await readJsonBodyBounded(request);
    const visitorHash = hashVisitor(getClientIp(request));

    const outcome = await startStudioGeneration({ body, visitorHash });
    return NextResponse.json(outcome, { status: outcome.status === "succeeded" ? 200 : 202 });
  } catch (err) {
    if (err instanceof HttpGuardError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof StudioServiceError) {
      return NextResponse.json(
        { error: err.message, ...(err.generationId ? { generationId: err.generationId } : {}) },
        { status: err.status },
      );
    }
    return NextResponse.json({ error: "Generation failed unexpectedly." }, { status: 500 });
  }
}
