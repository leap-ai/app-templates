import { NextResponse } from "next/server";
import { assertAccessToken, getClientIp, HttpGuardError } from "@/lib/http-guards";
import { hashVisitor } from "@/lib/limits";
import { pollStudioGeneration, StudioServiceError } from "@/lib/studio-service";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertAccessToken(request);
    const { id } = await context.params;
    const pollToken = request.headers.get("x-poll-token")?.trim() ?? "";
    if (!pollToken) {
      return NextResponse.json({ error: "Missing poll token." }, { status: 400 });
    }
    const visitorHash = hashVisitor(getClientIp(request));
    const outcome = await pollStudioGeneration({
      generationId: id,
      pollToken,
      visitorHash,
    });
    return NextResponse.json(outcome);
  } catch (err) {
    if (err instanceof HttpGuardError || err instanceof StudioServiceError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: "Could not check generation status." }, { status: 500 });
  }
}
