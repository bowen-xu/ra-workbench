// Original workspace/sandbox.rs, c54f796: shared protected-resource policy for native workspace execution.
import path from 'node:path';
import { realpath, access } from 'node:fs/promises';
import { RunError } from '@research-assistant/agent-core/runner';
import type { AppStore } from '../../storage/app-store.mts';

const startsWith = (candidate: string, root: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative === '' || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

export async function protectedPaths(store: AppStore, work: string): Promise<string[]> {
  try {
    const workspaceRoot = store.workspaceResourceDirectory();
    const workspaceDirName = path.basename(workspaceRoot);
    const parent = path.dirname(workspaceRoot);
    if (parent === workspaceRoot)
      throw new Error();
    const data = await realpath(parent);
    const configPath = store.agentConfigurationDirectory();
    let exists = true;
    try {
      await access(configPath);
    } catch {
      exists = false;
    }
    const config = exists ? await realpath(configPath) : path.join(await realpath(path.dirname(configPath)), path.basename(configPath));
    return protectedPathsForRoots(data, config, work, workspaceDirName);
  } catch (cause) {
    if (cause instanceof RunError)
      throw cause;
    throw new RunError('ToolRejected');
  }
}

export function protectedPathsForRoots(data: string, config: string, work: string, workspaceDirName = 'workspaces'): string[] {
  if (startsWith(config, work))
    throw new RunError('ToolRejected');
  const protectedPaths = startsWith(work, config) ? [] : [config];
  for (const name of [
    workspaceDirName,
    "objects",
    "semantic-indexes",
    "cache",
    "backups",
    "research-assistant.sqlite3",
    "research-assistant.sqlite3-wal",
    "research-assistant.sqlite3-shm",
  ]) {
    protectedPaths.push(path.join(data, name));
  }
  return protectedPaths;
}
