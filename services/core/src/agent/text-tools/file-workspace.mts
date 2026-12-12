// Borrow the workspace turn's existing lazy native owner, never allocate another lease.
import type { Binding } from '../repository/execution-workspaces.mts';
import type { WorkspaceShellHost } from '../shell-tools/workspace-host.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { WorkspaceGrant } from './file.mts';

export interface FileWorkspace {
  host: WorkspaceShellHost;
  binding: Binding;
  grant: WorkspaceGrant;
}
export abstract class FileWorkspaceSource {
  abstract workspace(record: SubmissionRecord): Promise<FileWorkspace>;
  currentLease(_record: SubmissionRecord): string | null {
    return null;
  }
}
export type FileWorkspaceHandle = FileWorkspaceSource | null;

export function originalGrant(): WorkspaceGrant {
  return { kind: 'Original' };
}

export function generationGrant(generation: number, predecessor: string): WorkspaceGrant {
  return {
    kind: 'Generation',
    generation,
    predecessor,
  };
}
