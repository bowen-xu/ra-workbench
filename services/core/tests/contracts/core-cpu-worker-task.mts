import {threadId} from 'node:worker_threads';
import {setTimeout as delay} from 'node:timers/promises';

export async function identify(input: {readonly value: string}): Promise<{readonly value: string; readonly threadId: number}> {
  return {value: input.value, threadId};
}

export async function delayed(input: {readonly value: string; readonly milliseconds: number}): Promise<{readonly value: string; readonly threadId: number}> {
  await delay(input.milliseconds);
  return {value: input.value, threadId};
}

export function fail(input: {readonly message: string}): never {
  throw new Error(input.message);
}
