import { NextResponse } from "next/server";
import { validateDeploymentSpendGuard } from "@/lib/limits";
import { STUDIO_MODELS } from "@/lib/models";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = validateDeploymentSpendGuard();
  return NextResponse.json({
    generationEnabled: guard.generationEnabled,
    requiresAccessToken: guard.hasAccessToken,
    hasRedis: guard.hasRedis,
    disabledReason: guard.disabledReason,
    dailySpendCapUsd: guard.dailySpendCapUsd,
    perVisitorDailyRuns: guard.perVisitorDailyRuns,
    maxSingleRunUsd: guard.maxSingleRunUsd,
    models: STUDIO_MODELS,
  });
}
