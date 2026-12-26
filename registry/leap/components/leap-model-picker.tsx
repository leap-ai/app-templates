"use client";

import { useId } from "react";

export type LeapModality = "image" | "video" | "audio";

export interface LeapModelOption {
  id: string;
  label: string;
  modality: LeapModality;
  priceHint: string;
  summary: string;
}

export const LEAP_FLAGSHIP_MODELS: readonly LeapModelOption[] = [
  {
    id: "google/nano-banana-3",
    label: "Nano Banana 3",
    modality: "image",
    priceHint: "$0.15 / image",
    summary: "Flagship image model for clear text and photo realism.",
  },
  {
    id: "black-forest-labs/flux-3.1-image",
    label: "FLUX 3.1 Image",
    modality: "image",
    priceHint: "$0.06 / image",
    summary: "Fast flagship image model with sharp light and layout.",
  },
  {
    id: "kling/kling-4.0",
    label: "Kling 4.0",
    modality: "video",
    priceHint: "$0.46 / second",
    summary: "Flagship video model for 5, 10, or 15 second clips.",
  },
  {
    id: "google/veo-3.1-fast",
    label: "Veo 3.1 Fast",
    modality: "video",
    priceHint: "$0.20 / second (silent)",
    summary: "Fast 4, 6, or 8 second video clips with explicit sound control.",
  },
  {
    id: "elevenlabs/eleven-v4",
    label: "Eleven v4",
    modality: "audio",
    priceHint: "$0.00016 / character",
    summary: "Natural text-to-speech voice model.",
  },
] as const;

export interface LeapModelPickerProps {
  value: string;
  onChange: (modelId: string) => void;
  models?: readonly LeapModelOption[];
  disabled?: boolean;
  name?: string;
}

/**
 * Accessible flagship model selector for image, video and speech in Leap API apps.
 * Uses native radio inputs for standard keyboard navigation and semantic Tailwind tokens.
 */
export function LeapModelPicker({
  value,
  onChange,
  models = LEAP_FLAGSHIP_MODELS,
  disabled = false,
  name,
}: LeapModelPickerProps) {
  const fallbackName = useId();
  const groupName = name ?? `leap-model-${fallbackName}`;

  return (
    <fieldset className="grid gap-2 border-0 p-0 sm:grid-cols-2" disabled={disabled}>
      <legend className="sr-only">Select a Leap model</legend>
      {models.map((model) => {
        const selected = model.id === value;
        return (
          <label
            key={model.id}
            className={[
              "flex flex-col gap-1 rounded-lg border p-3 text-left transition-colors",
              "has-[:focus-visible]:outline-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              selected
                ? "border-primary bg-primary/5 text-foreground"
                : "border-border bg-card text-card-foreground hover:bg-muted/50",
              disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer",
            ].join(" ")}
          >
            <input
              type="radio"
              name={groupName}
              value={model.id}
              checked={selected}
              disabled={disabled}
              onChange={() => onChange(model.id)}
              className="sr-only"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{model.label}</span>
              <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                {model.priceHint}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">{model.summary}</p>
            <span className="font-mono text-[11px] text-muted-foreground">{model.id}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
