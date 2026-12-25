"use client";

export interface LeapQuoteSummary {
  modelId: string;
  costUsd: string;
  holdUsd?: string;
}

export interface LeapQuoteConfirmProps {
  quote: LeapQuoteSummary;
  onApprove: () => void;
  onCancel: () => void;
  busy?: boolean;
}

/**
 * Quote-first confirmation panel for paid Leap API generations.
 * Shows the quoted USD price, any higher temporary hold, and the $0 failed-run guarantee.
 */
export function LeapQuoteConfirm({
  quote,
  onApprove,
  onCancel,
  busy = false,
}: LeapQuoteConfirmProps) {
  const showHold = Boolean(quote.holdUsd && quote.holdUsd !== quote.costUsd);

  return (
    <div
      role="region"
      aria-label="Price approval"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">Exact Leap quote: ${quote.costUsd} USD</span>
          {showHold ? (
            <span className="text-xs text-muted-foreground">
              Temporary authorization hold: ${quote.holdUsd} USD. The unused hold returns automatically.
            </span>
          ) : null}
        </div>
        <span className="font-mono text-xs text-muted-foreground">{quote.modelId}</span>
      </div>

      <p className="text-xs text-muted-foreground">
        Failed or canceled runs on Leap cost $0. Leap charges credit only when the run succeeds.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onApprove}
          className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? "In progress..." : `Approve $${quote.costUsd} and run`}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="inline-flex h-9 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
