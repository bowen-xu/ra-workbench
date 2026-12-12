// Original core/ai/codex_app_server/process_reader.rs, Workbench c54f796.
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { CodexAppServerManager } from '../codex-app-server.mts';
import { AiError } from '../error.mts';

export async function spawnReader(bridge: CodexAppServerManager, stdout: Readable, generation: string): Promise<void> {
  const lines = createInterface({ input: stdout, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (!await readMessage(bridge, generation, message))
        return;
    }
  } catch { }
  finally {
    lines.close();
  }
  await readerClosed(bridge, generation);
}

export async function readMessage(bridge: CodexAppServerManager, generation: string, message: Record<string, unknown>): Promise<boolean> {
  await using lock = await bridge.processLock.lock();
  if (bridge.process.generation !== generation)
    return false;
  const id = typeof message.id === 'number' && Number.isSafeInteger(message.id) && message.id >= 0 ? BigInt(message.id) : null;
  const sender = id === null ? undefined : bridge.pending.get(id);
  if (sender) {
    bridge.pending.delete(id!);
    if (Object.hasOwn(message, 'error')) {
      sender.reject(new AiError('Provider', 'invalid_response'));
    } else {
      sender.resolve(message.result ?? null);
    }
  } else if (Object.hasOwn(message, 'method')) {
    if (message.method === 'account/updated') {
      bridge.authEpoch.sendReplace(randomUUID());
    }
    bridge.notifications.send(message);
  }
  return true;
}

export async function readerClosed(bridge: CodexAppServerManager, generation: string): Promise<void> {
  await using lock = await bridge.processLock.lock();
  if (bridge.process.generation !== generation)
    return;
  bridge.process.generation = randomUUID();
  bridge.authEpoch.sendReplace(randomUUID());
  failPending(bridge);
  bridge.process.initialized = false;
  bridge.process.stdin = null;
  bridge.process.child = null;
}

export function failPending(bridge: CodexAppServerManager): void {
  for (const sender of bridge.pending.values()) {
    sender.reject(new AiError('TemporaryUnavailable'));
  }
  bridge.pending.clear();
}
