import { StudioApp } from "@/components/studio-app";
import { GALLERY_SAMPLES } from "@/lib/gallery";
import { validateDeploymentSpendGuard } from "@/lib/limits";
import { STUDIO_MODELS } from "@/lib/models";

export const dynamic = "force-dynamic";

export default function HomePage() {
  const guard = validateDeploymentSpendGuard();
  return (
    <StudioApp
      initialConfig={{
        generationEnabled: guard.generationEnabled,
        requiresAccessToken: guard.hasAccessToken,
        hasRedis: guard.hasRedis,
        disabledReason: guard.disabledReason,
        dailySpendCapUsd: guard.dailySpendCapUsd,
        perVisitorDailyRuns: guard.perVisitorDailyRuns,
        maxSingleRunUsd: guard.maxSingleRunUsd,
      }}
      models={STUDIO_MODELS}
      samples={GALLERY_SAMPLES}
    />
  );
}
