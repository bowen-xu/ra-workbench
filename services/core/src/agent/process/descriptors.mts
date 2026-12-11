// Original exhaustive child descriptor isolation, implemented by libc spawn actions before exec.
// Codex e363b08c, Copyright 2025 OpenAI, Apache-2.0. No JavaScript callback runs between fork and exec.
import { readdirSync } from 'node:fs';
import koffi from 'koffi';
import { posix, statusChecked } from './posix.mts';
import { ProcessError } from '../process.mts';

export class DescriptorPlan {
  private constructor(readonly upper: number | null) { }
  static prepare() {
    if (process.platform === 'linux')
      return new DescriptorPlan(null);
    if (process.platform !== 'darwin')
      throw new ProcessError('Unsupported');
    const fn = posix().library.func('int sysctlbyname(const char *name, void *old, unsigned long *length, const void *newValue, unsigned long newLength)');
    const limit = new Int32Array(1);
    const size = new BigUint64Array([4n]);
    const status = fn('kern.maxfilesperproc', limit, size, null, 0);
    if (status !== 0 || size[0] !== 4n || limit[0]! < 3) {
      throw new ProcessError('Io', 'InvalidData');
    }
    let upper = limit[0]!;
    for (const name of readdirSync('/dev/fd')) {
      if (!/^\d+$/u.test(name) || !Number.isSafeInteger(Number(name))) {
        throw new ProcessError('Io', 'InvalidData');
      }
      upper = Math.max(upper, Number(name) + 1);
    }
    if (upper > 1048576)
      throw new ProcessError('Unsupported');
    return new DescriptorPlan(upper);
  }
  /** Explicit stdio dup/open actions retain only those descriptors; every other child FD closes on exec. */
  apply(actions: Buffer) {
    if (process.platform === 'darwin')
      return 0x4000;
    if (process.platform === 'linux') {
      const closeFrom = posix().library.func('int posix_spawn_file_actions_addclosefrom_np(void *actions, int first)');
      statusChecked(closeFrom(actions, 3));
      return 0;
    }
    throw new ProcessError('Unsupported');
  }
}
