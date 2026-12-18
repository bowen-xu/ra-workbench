// Platform-neutral offline sandbox entrypoint; delegates to Seatbelt (macOS), Bubblewrap (Linux), or fail-closed adapter.
import type { ProcessSpec } from '../process.mts';
import { offlineSandboxAdapterForPlatform, type OfflineSandboxPaths } from './sandbox-adapter.mts';

export type { OfflineSandboxPaths };

export async function prepareOfflineSandbox(command: ProcessSpec, paths: OfflineSandboxPaths): Promise<ProcessSpec> {
  return offlineSandboxAdapterForPlatform(process.platform).prepareOfflineCommand(command, paths);
}
