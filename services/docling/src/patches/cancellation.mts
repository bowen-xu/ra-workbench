/** Original optional atomic cancel flag, observed only at buffered page boundaries. */
export function cancelled(signal?: AbortSignal | null): boolean { return signal?.aborted ?? false; }
export function checkCancelled(signal?: AbortSignal | null): void {
  if (cancelled(signal)) throw new Error('conversion cancelled');
}
export function expiredOrCancelled(deadline: number | null, now: number, signal?: AbortSignal | null): boolean {
  return deadline !== null && now >= deadline || cancelled(signal);
}
