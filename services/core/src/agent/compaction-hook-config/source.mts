// Original compaction_hook_config/source.rs, c54f796. Authorize the exact opened root before any child/config probe.
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { BigIntStats } from 'node:fs';
import { Directory, readBoundedFile } from '../instructions/directory.mts';
import type { InstructionRootIdentity } from '../instructions.mts';
import { HookConfigError, parse, type HookConfiguration } from '../compaction-hook-config.mts';

export async function load(root: string, authorize: (root: InstructionRootIdentity) => void | Promise<void>): Promise<HookConfiguration | null> {
  try {
    if (!isAbsolute(root) || await realpath(root) !== root)
      throw new HookConfigError();
    await using directory = await Directory.root(root);
    const [device, inode] = await directory.identity();
    await authorize({
      canonicalPath: root,
      device,
      inode,
    });
    const agent = await directory.optionalChild('agent');
    if (agent === null)
      return null;
    try {
      const file = await agent.configFile('hooks.toml');
      if (file === null)
        return null;
      try {
        if ((await file.stat({ bigint: true }) as BigIntStats).size > 256n * 1024n) {
          throw new HookConfigError();
        }
        const bytes = await readBoundedFile(file, 256 * 1024 + 1);
        return parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
      } finally {
        await file.close();
      }
    } finally {
      await agent.close();
    }
  } catch {
    throw new HookConfigError();
  }
}
