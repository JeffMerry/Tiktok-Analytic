interface LoadErrorProps {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
  retryLabel?: string;
}

export function LoadError({ message, onRetry, retrying = false, retryLabel = "ลองโหลดใหม่" }: LoadErrorProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-destructive/60 py-2 pl-4" role="alert">
      <p className="text-sm leading-relaxed text-destructive">{message}</p>
      <button type="button" onClick={onRetry} disabled={retrying}
        className="min-h-11 shrink-0 rounded-lg border border-border bg-card px-4 text-sm font-medium hover:bg-secondary disabled:cursor-wait disabled:opacity-60">
        {retrying ? "กำลังโหลด…" : retryLabel}
      </button>
    </div>
  );
}
