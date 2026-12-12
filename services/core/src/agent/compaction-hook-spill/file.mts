// Original compaction_hook_spill/file.rs, c54f796. Already authorized recovery root; this adapter grants no new tool access.
import path from 'node:path';
import { realpath, stat, open, link, unlink } from 'node:fs/promises';
import { v4 as newUuid } from '../../runtime/uuid.mts';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import { isNilUuid, utf8Length } from '@research-assistant/agent-core/primitives';
import { HookSpillStore } from './store.mts';
import * as unix from './file/unix.mts';

export class FileHookSpillStore extends HookSpillStore {
  constructor(readonly root: string) {
    super();
    if (!path.isAbsolute(root))
      throw new hooks.HookContextError();
  }
  static new(root: string) {
    return new FileHookSpillStore(root);
  }
  async save(request: hooks.CompactionHookRequest, text: string): Promise<string> {
    try {
      if (isNilUuid(request.conversation_id) || isNilUuid(request.operation_id) || utf8Length(text) > 32n * 1024n * 1024n || await realpath(this.root) !== this.root || !(await stat(this.root)).isDirectory()) {
        throw new hooks.HookContextError();
      }
      const target = path.join(this.root, `hook-output-${request.conversation_id}-${request.operation_id}-${newUuid()}.txt`);
      if (/[\n\r\0]/u.test(target))
        throw new hooks.HookContextError();
      if (process.platform === 'darwin' || process.platform === 'linux') {
        await unix.save(this.root, target, Buffer.from(text));
      } else {
        await savePortable(this.root, target, Buffer.from(text));
      }
      return target;
    } catch {
      throw new hooks.HookContextError();
    }
  }
}

export async function savePortable(root: string, target: string, text: Uint8Array): Promise<void> {
  const temporary = path.join(root, `.hook-output-${newUuid()}.tmp`);
  let file;
  try {
    file = await open(temporary, 'wx', 0o600);
    await file.writeFile(text);
    await file.sync();
    await link(temporary, target);
  } catch {
    throw new hooks.HookContextError();
  } finally {
    await file?.close();
    if (file !== undefined)
      await unlink(temporary);
  }
}
