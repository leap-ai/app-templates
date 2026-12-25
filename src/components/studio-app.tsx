"use client";

import { useRef, useState } from "react";
import type { GallerySample } from "@/lib/gallery";
import type { StudioModality, StudioModel } from "@/lib/models";

interface StudioConfig {
  generationEnabled: boolean;
  requiresAccessToken: boolean;
  hasRedis: boolean;
  disabledReason: string | null;
  dailySpendCapUsd: string;
  perVisitorDailyRuns: number;
  maxSingleRunUsd: string;
}

interface PendingQuote {
  modelId: string;
  modality: StudioModality;
  costUsd: string;
  holdUsd: string;
  quoteToken: string;
}

interface CompletedOutput {
  id: string;
  modelId: string;
  modality: StudioModality;
  costUsd: string | null;
  downloadUrl: string;
}

const MODALITY_TABS: Array<{ id: StudioModality; label: string }> = [
  { id: "image", label: "Image" },
  { id: "video", label: "Video" },
  { id: "audio", label: "Speech" },
];

export function StudioApp({
  initialConfig,
  models,
  samples,
}: {
  initialConfig: StudioConfig;
  models: readonly StudioModel[];
  samples: readonly GallerySample[];
}) {
  const [modality, setModality] = useState<StudioModality>("image");
  const [modelId, setModelId] = useState<string>(models[0]?.id ?? "google/nano-banana-3");
  const [prompt, setPrompt] = useState<string>(
    "A calm Swiss alpine lake with a wooden boathouse mirroring snow-dusted peaks in morning light",
  );
  const [aspectRatio, setAspectRatio] = useState<string>("16:9");
  const [duration, setDuration] = useState<number>(5);
  const [accessToken, setAccessToken] = useState<string>("");

  const [pendingQuote, setPendingQuote] = useState<PendingQuote | null>(null);
  const [isQuoting, setIsQuoting] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [remainingRuns, setRemainingRuns] = useState<number | null>(null);
  const [result, setResult] = useState<CompletedOutput | null>(null);
  const [resumablePoll, setResumablePoll] = useState<{
    generationId: string;
    pollToken: string;
    modality: StudioModality;
  } | null>(null);
  const [galleryFilter, setGalleryFilter] = useState<"all" | "image" | "video">("all");

  const quoteSeqRef = useRef(0);
  const quoteAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);

  const modalityModels = models.filter((m) => m.modality === modality);
  const activeModel = models.find((m) => m.id === modelId) ?? modalityModels[0] ?? models[0]!;

  function invalidateQuote() {
    quoteSeqRef.current += 1;
    quoteAbortRef.current?.abort();
    quoteAbortRef.current = null;
    setPendingQuote(null);
    setErrorMessage(null);
  }

  function handleSwitchModality(nextModality: StudioModality) {
    if (isGenerating) return;
    invalidateQuote();
    setModality(nextModality);
    const first = models.find((m) => m.modality === nextModality);
    if (first) {
      setModelId(first.id);
      if (first.defaultAspectRatio) setAspectRatio(first.defaultAspectRatio);
      if (first.defaultDuration) setDuration(first.defaultDuration);
      if (nextModality === "audio") {
        setPrompt("Welcome to Leap. One API for flagship image, video, audio, and 3D models.");
      } else if (nextModality === "video") {
        setPrompt("Slow aerial pan over misty coastal cliffs at golden hour, crisp natural light");
      } else {
        setPrompt("A calm Swiss alpine lake with a wooden boathouse mirroring snow-dusted peaks in morning light");
      }
    }
  }

  function handleSelectModel(nextId: string) {
    if (isGenerating) return;
    invalidateQuote();
    setModelId(nextId);
    const found = models.find((m) => m.id === nextId);
    if (found?.defaultAspectRatio) setAspectRatio(found.defaultAspectRatio);
    if (found?.defaultDuration) setDuration(found.defaultDuration);
  }

  function buildAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (accessToken.trim()) {
      headers["x-app-access-token"] = accessToken.trim();
    }
    return headers;
  }

  async function handleCheckPrice(event: React.FormEvent) {
    event.preventDefault();
    if (isGenerating) return;
    if (!initialConfig.generationEnabled) {
      setErrorMessage(initialConfig.disabledReason ?? "Live generation is disabled on this deployment.");
      return;
    }

    invalidateQuote();
    const mySeq = quoteSeqRef.current;
    const controller = new AbortController();
    quoteAbortRef.current = controller;
    setIsQuoting(true);
    setStatusMessage("Checking exact price from Leap...");
    setErrorMessage(null);

    try {
      const res = await fetch("/api/quote", {
        method: "POST",
        headers: buildAuthHeaders(),
        signal: controller.signal,
        body: JSON.stringify({
          modelId: activeModel.id,
          prompt,
          aspectRatio: activeModel.modality === "audio" ? undefined : aspectRatio,
          duration: activeModel.modality === "video" ? duration : undefined,
        }),
      });
      const data = await res.json();
      if (mySeq !== quoteSeqRef.current) return;
      if (!res.ok) {
        setErrorMessage(data.error || "Could not fetch price quote.");
        setStatusMessage(null);
        return;
      }
      setPendingQuote(data as PendingQuote);
      setStatusMessage(null);
    } catch (err) {
      if (mySeq !== quoteSeqRef.current || controller.signal.aborted) return;
      setErrorMessage(err instanceof Error ? err.message : "Could not check price.");
      setStatusMessage(null);
    } finally {
      if (mySeq === quoteSeqRef.current) {
        setIsQuoting(false);
      }
    }
  }

  function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function pollUntilDone(generationId: string, pollToken: string, runModality: StudioModality) {
    const controller = new AbortController();
    pollAbortRef.current = controller;
    setResumablePoll({ generationId, pollToken, modality: runModality });
    let consecutiveErrors = 0;

    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (controller.signal.aborted) return;
      setStatusMessage(`Rendering on Leap (${generationId})... check ${attempt + 1}`);
      const headers: Record<string, string> = { "x-poll-token": pollToken };
      if (accessToken.trim()) {
        headers["x-app-access-token"] = accessToken.trim();
      }

      let res: Response;
      let data: Record<string, unknown>;
      try {
        res = await fetch(`/api/generations/${encodeURIComponent(generationId)}`, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        data = (await res.json()) as Record<string, unknown>;
      } catch (err) {
        if (controller.signal.aborted) return;
        consecutiveErrors += 1;
        if (consecutiveErrors < 3) {
          setStatusMessage(`Temporary network hiccup on ${generationId}. Retrying...`);
          await sleepAbortable(2500, controller.signal);
          continue;
        }
        throw err instanceof Error ? err : new Error("Network error while checking status.");
      }

      if (!res.ok) {
        if (res.status >= 500 && consecutiveErrors < 3) {
          consecutiveErrors += 1;
          setStatusMessage(`Temporary status check error (${res.status}) on ${generationId}. Retrying...`);
          await sleepAbortable(2500, controller.signal);
          continue;
        }
        throw new Error(String(data.error || `Status check failed (HTTP ${res.status}).`));
      }
      consecutiveErrors = 0;

      if (data.status === "succeeded" && data.result && typeof data.result === "object") {
        const out = data.result as { id: string; modelId: string; costUsd: string | null; downloadUrl: string };
        setResult({
          id: out.id,
          modelId: out.modelId,
          modality: runModality,
          costUsd: out.costUsd,
          downloadUrl: out.downloadUrl,
        });
        setResumablePoll(null);
        setStatusMessage(null);
        return;
      }

      if (data.status === "failed" || data.status === "canceled") {
        setResumablePoll(null);
        throw new Error(String(data.error || "Generation failed on Leap. Failed runs cost $0."));
      }

      await sleepAbortable(2500, controller.signal);
    }

    throw new Error(`Still rendering (${generationId}). Select Resume checking or view your Leap library.`);
  }

  async function handleResumePolling() {
    if (!resumablePoll || isGenerating) return;
    setIsGenerating(true);
    setErrorMessage(null);
    try {
      await pollUntilDone(resumablePoll.generationId, resumablePoll.pollToken, resumablePoll.modality);
    } catch (err) {
      if (pollAbortRef.current?.signal.aborted) {
        setStatusMessage("Paused status checks locally. Select Resume checking anytime.");
      } else {
        setErrorMessage(err instanceof Error ? err.message : "Could not resume status check.");
        setStatusMessage(null);
      }
    } finally {
      pollAbortRef.current = null;
      setIsGenerating(false);
    }
  }

  async function handleConfirmGenerate() {
    if (!pendingQuote || isGenerating) return;
    const activeQuote = pendingQuote;
    setIsGenerating(true);
    setErrorMessage(null);
    setStatusMessage(`Generating with ${activeQuote.modelId}...`);

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: buildAuthHeaders(),
        body: JSON.stringify({
          modelId: activeQuote.modelId,
          prompt,
          aspectRatio: activeModel.modality === "audio" ? undefined : aspectRatio,
          duration: activeModel.modality === "video" ? duration : undefined,
          quoteToken: activeQuote.quoteToken,
        }),
      });
      const data = await res.json();
      setPendingQuote(null);

      if (!res.ok) {
        setErrorMessage(data.error || "Generation could not start.");
        setStatusMessage(null);
        return;
      }

      if (typeof data.remainingVisitorRuns === "number") {
        setRemainingRuns(data.remainingVisitorRuns);
      }

      if (data.status === "succeeded" && data.result) {
        setResult({
          id: data.result.id,
          modelId: data.result.modelId,
          modality: activeQuote.modality,
          costUsd: data.result.costUsd,
          downloadUrl: data.result.downloadUrl,
        });
        setStatusMessage(null);
        return;
      }

      if (data.generationId && data.pollToken) {
        await pollUntilDone(data.generationId, data.pollToken, activeQuote.modality);
      }
    } catch (err) {
      if (pollAbortRef.current?.signal.aborted) {
        setStatusMessage("Stopped polling locally. If the run started on Leap, check your dashboard.");
      } else {
        setErrorMessage(err instanceof Error ? err.message : "Generation failed.");
        setStatusMessage(null);
      }
    } finally {
      pollAbortRef.current = null;
      setIsGenerating(false);
    }
  }

  function handleStopPolling() {
    pollAbortRef.current?.abort();
    setStatusMessage("Paused status checks locally. Select Resume checking anytime.");
  }

  function handleLoadSample(sample: GallerySample) {
    if (isGenerating) return;
    invalidateQuote();
    setModality(sample.modality);
    setModelId(sample.suggestedModelId);
    setPrompt(sample.prompt);
    setAspectRatio(sample.aspectRatio);
  }

  const visibleSamples =
    galleryFilter === "all" ? samples : samples.filter((s) => s.modality === galleryFilter);

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-4 border-b border-neutral-200 pb-6 dark:border-neutral-800 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <p className="text-xs font-medium uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            Leap Next.js Starter · @leap-ai/sdk
          </p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Multi-Modal AI Media Studio
          </h1>
          <p className="max-w-2xl text-sm text-neutral-600 dark:text-neutral-400">
            Generate images, video clips, and natural speech with server-side key isolation, quote-first confirmation,
            and per-visitor Upstash Redis spend caps. Failed runs cost $0.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`rounded-full px-3 py-1 font-medium ${
              initialConfig.generationEnabled
                ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                : "bg-amber-100 text-amber-950 dark:bg-amber-950 dark:text-amber-200"
            }`}
          >
            {initialConfig.generationEnabled ? "Live generation ready" : "Showcase Mode ($0)"}
          </span>
          <span className="rounded-full border border-neutral-200 px-3 py-1 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
            {initialConfig.hasRedis
              ? `Cap: $${initialConfig.dailySpendCapUsd}/day · ${initialConfig.perVisitorDailyRuns} runs/visitor`
              : initialConfig.requiresAccessToken
                ? "Invite-only (access token)"
                : `Local cap: $${initialConfig.dailySpendCapUsd}/day · ${initialConfig.perVisitorDailyRuns} runs/visitor`}
          </span>
        </div>
      </header>

      {initialConfig.disabledReason ? (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <p className="font-medium">Generation paused</p>
          <p className="mt-1 text-xs leading-relaxed opacity-90">{initialConfig.disabledReason}</p>
        </div>
      ) : null}

      <section className="grid gap-6 lg:grid-cols-12">
        <form
          onSubmit={handleCheckPrice}
          className="flex flex-col gap-5 rounded-2xl border border-neutral-200 bg-white p-5 shadow-xs dark:border-neutral-800 dark:bg-neutral-900 lg:col-span-5"
        >
          <div className="flex gap-1 rounded-xl bg-neutral-100 p-1 dark:bg-neutral-950">
            {MODALITY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                disabled={isGenerating}
                onClick={() => handleSwitchModality(tab.id)}
                className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium transition ${
                  modality === tab.id
                    ? "bg-white text-neutral-950 shadow-xs dark:bg-neutral-800 dark:text-white"
                    : "text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <label htmlFor="model-select" className="block text-xs font-medium text-neutral-600 dark:text-neutral-300">
              Flagship model
            </label>
            <select
              id="model-select"
              value={activeModel.id}
              disabled={isGenerating}
              onChange={(e) => handleSelectModel(e.target.value)}
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2.5 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            >
              {modalityModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} — {m.badge} (~${m.estimatedUsd})
                </option>
              ))}
            </select>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">{activeModel.description}</p>
          </div>

          <div className="space-y-2">
            <label htmlFor="prompt-input" className="block text-xs font-medium text-neutral-600 dark:text-neutral-300">
              {activeModel.modality === "audio" ? "Voice script" : "Scene prompt"}
            </label>
            <textarea
              id="prompt-input"
              rows={4}
              maxLength={activeModel.maxTextLength}
              disabled={isGenerating}
              value={prompt}
              onChange={(e) => {
                invalidateQuote();
                setPrompt(e.target.value);
              }}
              className="w-full rounded-xl border border-neutral-300 bg-white p-3 text-sm leading-relaxed dark:border-neutral-700 dark:bg-neutral-950"
              placeholder={
                activeModel.modality === "audio"
                  ? "Write the text to speak..."
                  : "Describe the lighting, subject, and framing..."
              }
            />
          </div>

          {activeModel.aspectRatios ? (
            <div className="flex flex-wrap gap-3">
              <div className="min-w-36 flex-1 space-y-1.5">
                <label
                  htmlFor="aspect-select"
                  className="block text-xs font-medium text-neutral-600 dark:text-neutral-300"
                >
                  Aspect ratio
                </label>
                <select
                  id="aspect-select"
                  value={aspectRatio}
                  disabled={isGenerating}
                  onChange={(e) => {
                    invalidateQuote();
                    setAspectRatio(e.target.value);
                  }}
                  className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                >
                  {activeModel.aspectRatios.map((ar) => (
                    <option key={ar} value={ar}>
                      {ar}
                    </option>
                  ))}
                </select>
              </div>

              {activeModel.durations ? (
                <div className="min-w-28 flex-1 space-y-1.5">
                  <label
                    htmlFor="duration-select"
                    className="block text-xs font-medium text-neutral-600 dark:text-neutral-300"
                  >
                    Clip length
                  </label>
                  <select
                    id="duration-select"
                    value={duration}
                    disabled={isGenerating}
                    onChange={(e) => {
                      invalidateQuote();
                      setDuration(Number(e.target.value));
                    }}
                    className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                  >
                    {activeModel.durations.map((d) => (
                      <option key={d} value={d}>
                        {d} seconds
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}

          {initialConfig.requiresAccessToken ? (
            <div className="space-y-1.5">
              <label
                htmlFor="access-token-input"
                className="block text-xs font-medium text-neutral-600 dark:text-neutral-300"
              >
                Access token
              </label>
              <input
                id="access-token-input"
                type="password"
                autoComplete="off"
                value={accessToken}
                disabled={isGenerating}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="Required on this deployment"
                className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
              />
            </div>
          ) : null}

          {pendingQuote ? (
            <div className="space-y-3 rounded-xl border border-indigo-300 bg-indigo-50 p-4 text-sm dark:border-indigo-700 dark:bg-indigo-950/50">
              <p className="font-medium text-indigo-950 dark:text-indigo-100">
                Exact price: ${pendingQuote.costUsd} USD on {pendingQuote.modelId}
              </p>
              <p className="text-xs text-indigo-800 dark:text-indigo-200">
                Failed runs cost $0 and automatically restore your daily quota.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={invalidateQuote}
                  className="rounded-xl border border-neutral-300 px-3 py-2 text-xs font-medium dark:border-neutral-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={handleConfirmGenerate}
                  className="flex-1 rounded-xl bg-neutral-950 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
                >
                  Confirm and generate
                </button>
              </div>
            </div>
          ) : (
            <button
              type="submit"
              disabled={isQuoting || isGenerating || !initialConfig.generationEnabled}
              className="w-full rounded-xl bg-neutral-950 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-950 dark:hover:bg-neutral-200"
            >
              {isQuoting ? "Checking exact price..." : "Check exact price (free)"}
            </button>
          )}

          {statusMessage ? (
            <div className="flex items-center justify-between gap-2 text-xs text-neutral-600 dark:text-neutral-300">
              <span>{statusMessage}</span>
              {isGenerating && pollAbortRef.current ? (
                <button
                  type="button"
                  onClick={handleStopPolling}
                  className="underline underline-offset-2"
                >
                  Stop waiting
                </button>
              ) : null}
            </div>
          ) : null}

          {errorMessage ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-red-600 dark:text-red-400">
              <span>{errorMessage}</span>
              {resumablePoll && !isGenerating ? (
                <button
                  type="button"
                  onClick={handleResumePolling}
                  className="text-neutral-900 underline underline-offset-2 dark:text-white"
                >
                  Resume checking
                </button>
              ) : null}
            </div>
          ) : null}
          {!errorMessage && resumablePoll && !isGenerating ? (
            <button
              type="button"
              onClick={handleResumePolling}
              className="self-start text-xs font-medium underline underline-offset-2"
            >
              Resume checking ({resumablePoll.generationId})
            </button>
          ) : null}

          {remainingRuns !== null ? (
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Remaining runs today for this visitor: {remainingRuns}
            </p>
          ) : null}
        </form>

        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-neutral-200 bg-white p-5 shadow-xs dark:border-neutral-800 dark:bg-neutral-900 lg:col-span-7">
          {result ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">{result.modelId}</h2>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Run {result.id}
                    {result.costUsd ? ` · $${result.costUsd} USD` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={result.downloadUrl}
                    className="rounded-lg bg-neutral-950 px-3 py-1.5 text-xs font-medium text-white dark:bg-white dark:text-neutral-950"
                  >
                    Download
                  </a>
                  <button
                    type="button"
                    onClick={() => setResult(null)}
                    className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium dark:border-neutral-700"
                  >
                    Clear
                  </button>
                </div>
              </div>

              {result.modality === "image" ? (
                <img
                  src={`${result.downloadUrl}&inline=1`}
                  alt="Generated Leap output"
                  className="max-h-[480px] w-full rounded-xl object-contain bg-neutral-100 dark:bg-neutral-950"
                />
              ) : result.modality === "video" ? (
                <video
                  controls
                  playsInline
                  src={`${result.downloadUrl}&inline=1`}
                  className="max-h-[480px] w-full rounded-xl bg-black"
                />
              ) : (
                <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-6 dark:border-neutral-800 dark:bg-neutral-950">
                  <audio controls src={`${result.downloadUrl}&inline=1`} className="w-full" />
                </div>
              )}
            </div>
          ) : (
            <div className="flex h-full min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-neutral-300 p-8 text-center dark:border-neutral-700">
              <p className="text-sm font-medium">Your generated image, video, or audio appears here</p>
              <p className="mt-1 max-w-md text-xs text-neutral-500 dark:text-neutral-400">
                Select any sample below to load its prompt into the studio, or check a free quote to run live on Leap.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 pt-3 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
            <span>Server-only key · Quote-first HMAC · Single-attempt create</span>
            <a
              href="https://www.tryleap.ai/developers?utm_source=github&utm_medium=referral&utm_campaign=app_templates&utm_content=studio_footer"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-neutral-900 dark:hover:text-white"
            >
              Built with Leap API
            </a>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Saved Leap Showcase ($0 to explore)</h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Real Leap image and video outputs bundled for instant exploration without an API key.
            </p>
          </div>
          <div className="flex gap-1.5 text-xs">
            {(["all", "image", "video"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setGalleryFilter(f)}
                className={`rounded-lg px-3 py-1.5 font-medium capitalize ${
                  galleryFilter === f
                    ? "bg-neutral-950 text-white dark:bg-white dark:text-neutral-950"
                    : "border border-neutral-200 text-neutral-600 dark:border-neutral-800 dark:text-neutral-400"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {visibleSamples.map((sample) => (
            <article
              key={sample.id}
              className="flex flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900"
            >
              <div className="relative aspect-[4/3] w-full overflow-hidden bg-neutral-100 dark:bg-neutral-950">
                {sample.modality === "video" ? (
                  <video
                    controls
                    muted
                    playsInline
                    preload="metadata"
                    poster={sample.posterUrl}
                    src={sample.url}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <img src={sample.url} alt={sample.title} className="h-full w-full object-cover" loading="lazy" />
                )}
              </div>
              <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">{sample.title}</h3>
                    <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium uppercase text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                      {sample.modality}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-xs text-neutral-500 dark:text-neutral-400">{sample.prompt}</p>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                  <button
                    type="button"
                    onClick={() => handleLoadSample(sample)}
                    className="font-medium underline underline-offset-2"
                  >
                    Load prompt
                  </button>
                  <a
                    href={`/api/download?gallery=${encodeURIComponent(sample.url)}`}
                    className="text-neutral-500 underline underline-offset-2 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-white"
                  >
                    Download
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
