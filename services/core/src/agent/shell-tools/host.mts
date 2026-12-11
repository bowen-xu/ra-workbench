// Original shell_tools.rs ShellHost contract. No eager workspace adapter dependency.
import type { WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import type { ProcessRegistry } from '../process.mts';
import type { ShellRequest, ExecRequest } from '../shell-tools.mts';

export abstract class ShellHost {
  async scope(original: WorkspaceIdentity) {
    return original;
  }
  abstract authorize(scope: WorkspaceIdentity, request: ShellRequest): Promise<void>;
  abstract launch(registry: ProcessRegistry, scope: WorkspaceIdentity, request: ExecRequest): Promise<string>;
}
