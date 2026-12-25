export type StudioModality = "image" | "video" | "audio";

export interface StudioModel {
  id: string;
  name: string;
  modality: StudioModality;
  badge: string;
  estimatedUsd: string;
  description: string;
  aspectRatios?: readonly string[];
  defaultAspectRatio?: string;
  durations?: readonly number[];
  defaultDuration?: number;
  maxTextLength: number;
}

export const STUDIO_MODELS: readonly StudioModel[] = [
  {
    id: "google/nano-banana-3",
    name: "Nano Banana 3",
    modality: "image",
    badge: "Flagship image",
    estimatedUsd: "0.15",
    description: "Google's flagship image model with sharp typography, lighting, and multi-aspect support.",
    aspectRatios: ["1:1", "16:9", "9:16", "4:5"],
    defaultAspectRatio: "16:9",
    maxTextLength: 500,
  },
  {
    id: "black-forest-labs/flux-3.1-image",
    name: "FLUX 3.1 Image",
    modality: "image",
    badge: "Fast flagship",
    estimatedUsd: "0.06",
    description: "Fast, low-cost flagship image model for photorealistic scenes and product shots.",
    aspectRatios: ["1:1", "16:9", "9:16", "4:5"],
    defaultAspectRatio: "16:9",
    maxTextLength: 500,
  },
  {
    id: "kling/kling-4.0",
    name: "Kling 4.0",
    modality: "video",
    badge: "Flagship video",
    estimatedUsd: "2.30",
    description: "Flagship 1080p video generation with strong motion consistency (5s clip).",
    aspectRatios: ["16:9", "9:16", "1:1"],
    defaultAspectRatio: "16:9",
    durations: [5],
    defaultDuration: 5,
    maxTextLength: 400,
  },
  {
    id: "google/veo-3.1-fast",
    name: "Veo 3.1 Fast",
    modality: "video",
    badge: "Lower-cost video",
    estimatedUsd: "0.80",
    description: "Lower-cost fast video model for 4-second silent clips ($0.20/s).",
    aspectRatios: ["16:9", "9:16"],
    defaultAspectRatio: "16:9",
    durations: [4],
    defaultDuration: 4,
    maxTextLength: 400,
  },
  {
    id: "elevenlabs/eleven-v4",
    name: "Eleven v4",
    modality: "audio",
    badge: "Flagship speech",
    estimatedUsd: "0.02",
    description: "Expressive natural voice synthesis billed per character (~$0.00016/char).",
    maxTextLength: 500,
  },
] as const;

export const STUDIO_MODEL_MAP = new Map<string, StudioModel>(STUDIO_MODELS.map((m) => [m.id, m]));

export interface ValidatedStudioRequest {
  model: StudioModel;
  prompt: string;
  aspectRatio?: string;
  duration?: number;
  leapInput: Record<string, unknown>;
}

export function validateStudioRequest(raw: {
  modelId?: unknown;
  prompt?: unknown;
  aspectRatio?: unknown;
  duration?: unknown;
}): ValidatedStudioRequest {
  if (typeof raw.modelId !== "string" || !STUDIO_MODEL_MAP.has(raw.modelId)) {
    throw new Error("Unsupported model selected.");
  }
  const model = STUDIO_MODEL_MAP.get(raw.modelId)!;

  if (typeof raw.prompt !== "string") {
    throw new Error(model.modality === "audio" ? "Script text is required." : "Prompt is required.");
  }
  const prompt = raw.prompt
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (prompt.length < 3) {
    throw new Error(model.modality === "audio" ? "Enter at least 3 characters of script." : "Enter at least 3 characters for your prompt.");
  }
  if (prompt.length > model.maxTextLength) {
    throw new Error(`Input must be at most ${model.maxTextLength} characters.`);
  }

  if (model.modality === "audio") {
    return {
      model,
      prompt,
      leapInput: { text: prompt },
    };
  }

  const allowedRatios = model.aspectRatios ?? ["16:9"];
  const aspectRatio =
    typeof raw.aspectRatio === "string" && allowedRatios.includes(raw.aspectRatio)
      ? raw.aspectRatio
      : model.defaultAspectRatio ?? allowedRatios[0]!;

  if (model.modality === "video") {
    const allowedDurations = model.durations ?? [5];
    const requestedDur = typeof raw.duration === "number" ? raw.duration : Number(raw.duration);
    const duration = allowedDurations.includes(requestedDur)
      ? requestedDur
      : model.defaultDuration ?? allowedDurations[0]!;

    const leapInput: Record<string, unknown> = {
      prompt,
      aspect_ratio: aspectRatio,
      duration,
    };
    if (model.id === "google/veo-3.1-fast") {
      // Veo 3.1 Fast defaults to audio: true ($0.30/s); explicitly request silent video ($0.20/s).
      leapInput.audio = false;
    }

    return {
      model,
      prompt,
      aspectRatio,
      duration,
      leapInput,
    };
  }

  return {
    model,
    prompt,
    aspectRatio,
    leapInput: {
      prompt,
      aspect_ratio: aspectRatio,
    },
  };
}
