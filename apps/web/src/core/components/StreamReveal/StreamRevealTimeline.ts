export const STREAM_REVEAL_DURATION_MS = 120;

/** A source-text frontier: extending a stream preserves velocity and bounds lag. */
export class StreamRevealTimeline {
  private from: number;
  private target: number;
  private startedAt: number;
  private spanMs: number;
  constructor(private value: string, private streaming: boolean, now: number,
    private durationMs = STREAM_REVEAL_DURATION_MS) {
    this.durationMs = this.validDuration(durationMs);
    this.from = streaming ? 0 : value.length;
    this.target = value.length;
    this.startedAt = now;
    this.spanMs = this.from < this.target ? this.durationMs : 0;
  }
  position(now: number): number {
    if (this.from >= this.target || this.spanMs <= 0) return this.target;
    const fraction = Math.min(1, Math.max(0, (now - this.startedAt) / this.spanMs));
    return this.from + (this.target - this.from) * fraction;
  }
  update(value: string, streaming: boolean, now: number, durationMs = this.durationMs): void {
    const duration = this.validDuration(durationMs);
    const durationChanged = duration !== this.durationMs;
    if (value !== this.value || durationChanged) {
      const append = value.startsWith(this.value) && (this.streaming || streaming);
      if (append || value === this.value) {
        const current = this.position(now);
        const backlog = value.length - current;
        if (backlog <= 0 || duration === 0) {
          this.from = value.length;
          this.spanMs = 0;
        } else if (durationChanged) {
          this.from = current;
          this.spanMs = duration;
        } else {
          // Preserve active reveal velocity so frequent or small appends never
          // decelerate already-queued text (Zeno's-paradox lag), while bounding
          // total remaining reveal time by `duration`.
          const remainingPrevMs = Math.max(0, this.spanMs - Math.max(0, now - this.startedAt));
          const prevSpeed = remainingPrevMs > 0 && this.target > current
            ? (this.target - current) / remainingPrevMs
            : 0;
          const speed = Math.max(prevSpeed, backlog / duration);
          this.from = current;
          this.spanMs = backlog / speed;
        }
      } else {
        this.from = value.length;
        this.spanMs = 0;
      }
      this.target = value.length;
      this.startedAt = now;
      this.value = value;
      this.durationMs = duration;
    }
    this.streaming = streaming;
  }
  settle(): void {
    this.from = this.target;
    this.spanMs = 0;
  }
  get end(): number { return this.target; }
  private validDuration(value: number): number {
    return Number.isFinite(value) && value >= 0 ? value : STREAM_REVEAL_DURATION_MS;
  }
}
