import {setTimeout as delay} from 'node:timers/promises';

/** Original tokio::time::timeout, retaining the original case deadline. */
export async function timeout<Value>(milliseconds: number, pending: Promise<Value>): Promise<Value> {
  const controller = new AbortController();
  try {
    return await Promise.race([pending, delay(milliseconds, undefined, {signal: controller.signal}).then(() => {
      throw new Error(`original timeout expired after ${milliseconds} ms`);
    })]);
  } finally {controller.abort();}
}
