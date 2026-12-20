export function computeRemainingSeconds(percent: number, elapsedMs: number): number | null {
  if (!Number.isFinite(percent) || !Number.isFinite(elapsedMs)) {
    return null;
  }
  if (percent >= 100) {
    return 0;
  }
  // Avoid wildly noisy estimates at the very start of a job.
  if (percent < 2 || elapsedMs < 1_000) {
    return null;
  }
  const remainingMs = (elapsedMs * (100 - percent)) / percent;
  return Math.max(0, Math.ceil(remainingMs / 1_000));
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "Hesaplanıyor...";
  }
  const total = Math.ceil(seconds);
  if (total === 0) {
    return "0sn";
  }
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}sa ${String(mins).padStart(2, "0")}dk`;
  }
  if (mins > 0) {
    return `${mins}dk ${String(secs).padStart(2, "0")}sn`;
  }
  return `${secs}sn`;
}
