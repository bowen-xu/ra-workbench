// Original resource/skill command spawn_blocking result: retain domain errors separately from join failures.
import { OwnedTask } from '../runtime-plugins/native/owned-task.mts';

export async function commandWorker<T>(operation: () => Promise<T>, unavailable: () => unknown): Promise<T> {
  const task = new OwnedTask(async () => {
    try {
      return { ok: true, value: await operation() } as const;
    } catch (error) {
      return { ok: false, error } as const;
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw unavailable();
  }
  if (!result.ok)
    throw result.error;
  return result.value;
}
