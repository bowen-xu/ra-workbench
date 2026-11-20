import type {Connection} from './connection.mts';
export interface SqlObservation {
  readonly action?: number;
  readonly argument1?: string;
  readonly argument2?: string;
  readonly decision?: 'allow' | 'deny' | 'ignore';
  readonly count?: {readonly buffer: SharedArrayBuffer; readonly index: number};
  readonly gate?: {readonly buffer: SharedArrayBuffer; readonly entered: number; readonly released: number; readonly timedOut: number; readonly timeoutMs: number};
}
function object(value: unknown): value is Record<string, unknown> {return typeof value === 'object' && value !== null;}
function index(value: unknown, length: number): value is number {return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < length;}
/** Finite, internal observations: no JS closure crosses the worker boundary. */
export function sqlObservations(value: unknown): readonly SqlObservation[] {
  if (!Array.isArray(value)) throw new TypeError('SQLITE_OBSERVATION_INVALID');
  return value.map((entry: unknown): SqlObservation => {
    if (!object(entry)) throw new TypeError('SQLITE_OBSERVATION_INVALID');
    const {action, argument1, argument2, decision, count, gate} = entry;
    if (action !== undefined && (typeof action !== 'number' || !Number.isInteger(action) || action < 1 || action > 33)) throw new TypeError('SQLITE_OBSERVATION_ACTION_INVALID');
    if ((argument1 !== undefined && typeof argument1 !== 'string') || (argument2 !== undefined && typeof argument2 !== 'string')) throw new TypeError('SQLITE_OBSERVATION_ARGUMENT_INVALID');
    if (decision !== undefined && decision !== 'allow' && decision !== 'deny' && decision !== 'ignore') throw new TypeError('SQLITE_OBSERVATION_DECISION_INVALID');
    let counter: SqlObservation['count'], barrier: SqlObservation['gate'];
    if (count !== undefined) {
      if (!object(count) || !(count.buffer instanceof SharedArrayBuffer) || count.buffer.byteLength % 8 !== 0 || !index(count.index, count.buffer.byteLength / 8)) throw new TypeError('SQLITE_OBSERVATION_COUNT_INVALID');
      counter = {buffer: count.buffer, index: count.index};
    }
    if (gate !== undefined) {
      if (!object(gate) || !(gate.buffer instanceof SharedArrayBuffer) || gate.buffer.byteLength % 4 !== 0) throw new TypeError('SQLITE_OBSERVATION_GATE_INVALID');
      const length = gate.buffer.byteLength / 4;
      if (!index(gate.entered, length) || !index(gate.released, length) || !index(gate.timedOut, length) || new Set([gate.entered, gate.released, gate.timedOut]).size !== 3 || typeof gate.timeoutMs !== 'number' || !Number.isFinite(gate.timeoutMs) || gate.timeoutMs <= 0 || gate.timeoutMs > 2147483647) throw new TypeError('SQLITE_OBSERVATION_GATE_INVALID');
      barrier = {buffer: gate.buffer, entered: gate.entered, released: gate.released, timedOut: gate.timedOut, timeoutMs: gate.timeoutMs};
    }
    return {...(action === undefined ? {} : {action}), ...(argument1 === undefined ? {} : {argument1}), ...(argument2 === undefined ? {} : {argument2}), ...(decision === undefined ? {} : {decision}), ...(counter === undefined ? {} : {count: counter}), ...(barrier === undefined ? {} : {gate: barrier})};
  });
}
export async function observeSql(connection: Connection, rules: readonly SqlObservation[] | null): Promise<void> {
  if (connection.observe === undefined) throw new Error('SQLITE_CALLBACK_CONNECTION_REQUIRED');
  await connection.observe(rules === null ? null : sqlObservations(rules));
}
