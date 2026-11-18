import { DoclingError } from '../../error.mts';
import type { JsonValue } from '../../model.mts';
import { isValidProgress } from '../../task-control.mts';
import type { ParseControl, ParseProgress } from '../../task-control.mts';

export interface WaitClock { now(): number; nowNanoseconds?(): bigint; setTimer(callback: () => void, ms: number): unknown; clearTimer(timer: unknown): void }
const SYSTEM_CLOCK: WaitClock = {
  now: () => performance.now(), nowNanoseconds: () => process.hrtime.bigint(), setTimer: (callback, ms) => setTimeout(callback, ms),
  clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
};
type Event = { type: 'response'; value: JsonValue } | { type: 'requestError'; error: unknown }
  | { type: 'progress'; progress: ParseProgress } | { type: 'pollError'; error: unknown }
  | { type: 'cancel' } | { type: 'deadline' };

/** Responsive task states refresh inactivity even when page counts are unchanged. */
export async function forResponse(request: Promise<JsonValue>, poll: () => Promise<ParseProgress>, cancel: () => Promise<void>,
  control: ParseControl, timeoutMs: bigint, clock: WaitClock = SYSTEM_CLOCK): Promise<JsonValue> {
  const events: Event[] = []; let wake: (() => void) | undefined; let stopped = false;
  let pollTimer: unknown; let deadlineTimer: unknown; let lastError = '尚未收到有效任务状态响应';
  const nanosecondsPerMillisecond = 1_000_000n;
  const now = (): bigint => clock.nowNanoseconds?.() ?? BigInt(Math.round(clock.now() * 1_000_000));
  const timeout = timeoutMs * nanosecondsPerMillisecond;
  let cancelSent = false; let deadline = now() + timeout; let nextTick = clock.now();
  const push = (event: Event): void => { if (!stopped) { events.push(event); wake?.(); } };
  const resetDeadline = (): void => {
    if (deadlineTimer !== undefined) clock.clearTimer(deadlineTimer);
    const remaining = deadline - now();
    const milliseconds = remaining <= 0n ? 0n : (remaining + nanosecondsPerMillisecond - 1n) / nanosecondsPerMillisecond;
    deadlineTimer = clock.setTimer(() => push({ type: 'deadline' }), Number(milliseconds > 2_147_483_647n ? 2_147_483_647n : milliseconds));
  };
  const runPoll = (): void => {
    if (stopped) return;
    void poll().then(progress => push({ type: 'progress', progress }), error => push({ type: 'pollError', error })).finally(() => {
      if (stopped) return; nextTick += 300;
      pollTimer = clock.setTimer(runPoll, Math.max(0, nextTick - clock.now()));
    });
  };
  void request.then(value => push({ type: 'response', value }), error => push({ type: 'requestError', error }));
  void control.cancelled().then(() => push({ type: 'cancel' }));
  resetDeadline(); runPoll();
  try {
    for (;;) {
      if (!events.length) await new Promise<void>(resolve => { wake = resolve; });
      wake = undefined;
      const event = events.shift(); if (!event) continue;
      switch (event.type) {
        case 'response': return event.value;
        case 'requestError': throw event.error;
        case 'cancel':
          if (!cancelSent) { control.stage('cancelling'); await cancel(); cancelSent = true; deadline = now() + timeout; resetDeadline(); }
          break;
        case 'progress':
          if (isValidProgress(event.progress)) {
            deadline = now() + timeout; lastError = '已收到有效任务状态响应，之后持续无响应';
            control.update(event.progress); resetDeadline();
          } else lastError = '服务返回了无效的任务阶段或页数';
          break;
        case 'pollError': lastError = String(event.error); break;
        case 'deadline':
          if (now() >= deadline) throw new DoclingError('ResponseTimeout', '', { timeout: { timeoutMs, requestId: control.id, lastError } });
          resetDeadline(); break;
      }
    }
  } finally { stopped = true; if (pollTimer !== undefined) clock.clearTimer(pollTimer); if (deadlineTimer !== undefined) clock.clearTimer(deadlineTimer); }
}
