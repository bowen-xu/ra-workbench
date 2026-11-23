import {parentPort, threadId} from 'node:worker_threads';
import {setTimeout as delay} from 'node:timers/promises';

export function identify(input: {readonly value: string}): {readonly value: string; readonly threadId: number} {
  return {value: input.value, threadId};
}

export async function delayed(input: {readonly value: string; readonly milliseconds: number}): Promise<{readonly value: string; readonly threadId: number}> {
  await delay(input.milliseconds); return {value: input.value, threadId};
}

export function fail(input: {readonly message: string}): never {throw new Error(input.message);}

/** Deliberately sends an invalid failure envelope so the host-side protocol
 * guard is exercised before the worker's normal result arrives. */
export function malformedFailure(input: {readonly id: number}): string {
  parentPort!.postMessage({kind: 'failure', id: input.id, error: {name: 42, message: null}});
  return 'ignored';
}
