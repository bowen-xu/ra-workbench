// Original compaction_hook_spill/file/unix.rs, c54f796. Publish relative to the original no-follow directory owner.
import path from 'node:path';
import type { BigIntStats } from 'node:fs';
import { v4 as newUuid } from '../../../runtime/uuid.mts';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { Directory } from '../../instructions/directory.mts';
import * as storage from '../../workspace/storage.mts';

export async function save(root: string, target: string, bytes: Uint8Array) {
  try {
    await using directory = await Directory.root(root);
    const name = path.relative(root, target);
    if (name === '' || /[\/\\\0]/u.test(name))
      throw new hooks.HookContextError();
    await saveOpened(root, directory, name, bytes);
  } catch {
    throw new hooks.HookContextError();
  }
}

export async function saveOpened(root: string, directory: Directory, name: string, bytes: Uint8Array) {
  const temporary = `.hook-output-${newUuid()}.tmp`;
  let file, published;
  try {
    file = await storage.createFile(directory, temporary, bytes, false);
    let publication: unknown;
    let cleanup: unknown;
    try {
      storage.linkAt(directory, temporary, name);
    } catch (cause) {
      publication = cause;
    }
    try {
      await storage.unlinkFile(directory, Buffer.from(temporary));
    } catch (cause) {
      cleanup = cause;
    }
    if (publication !== undefined || cleanup !== undefined) {
      throw new hooks.HookContextError();
    }
    published = await directory.configFile(name);
    if (published === null)
      throw new hooks.HookContextError();
    const actual = await published.stat({ bigint: true }) as BigIntStats;
    const held = await file.stat({ bigint: true }) as BigIntStats;
    if (actual.dev !== held.dev || actual.ino !== held.ino) {
      throw new hooks.HookContextError();
    }
    await storage.sync(directory);
    await using current = await Directory.root(root);
    if (!ownedValueEqual(await current.identity(), await directory.identity())) {
      throw new hooks.HookContextError();
    }
  } catch {
    throw new hooks.HookContextError();
  } finally {
    await published?.close();
    await file?.close();
  }
}
