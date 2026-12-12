// Original workspace/lease/review.rs, c54f796: bounded review reads the exact selected before/after versions twice-fenced by inventory.
import { validatePath, type FileChange, type FileVersion } from '@research-assistant/agent-core/workspace';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Directory } from '../../instructions/directory.mts';
import { LeaseError } from '../../workspace.mts';
import type { WorkspaceLease } from '../lease.mts';
import { readVersion } from './change-bytes.mts';

export type ReviewContent = {
  readonly kind: 'Text';
  readonly text: string;
} | {
  readonly kind: 'Binary' | 'TooLarge';
};

export interface ChangeContent {
  readonly change: FileChange;
  readonly before: ReviewContent | null;
  readonly after: ReviewContent | null;
}

export async function changeContent(lease: WorkspaceLease, expected: FileChange): Promise<ChangeContent> {
  if (!(await lease.changes()).some(change => ownedValueEqual(change, expected))) {
    throw new LeaseError('Conflict');
  }
  const before = expected.before === null ? null : await read(lease.base, expected.path, expected.before);
  const after = expected.after === null ? null : await read(lease.work, expected.path, expected.after);
  if (!(await lease.changes()).some(change => ownedValueEqual(change, expected))) {
    throw new LeaseError('Conflict');
  }
  return {
    change: structuredClone(expected),
    before,
    after,
  };
}

async function read(root: Directory, path: string, expected: FileVersion): Promise<ReviewContent> {
  validatePath(path);
  if (expected.byte_size > 1024n * 1024n)
    return { kind: 'TooLarge' };
  const bytes = await readVersion(root, path, expected, 1024n * 1024n);
  if (bytes.includes(0))
    return { kind: 'Binary' };
  try {
    return { kind: 'Text', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { kind: 'Binary' };
  }
}
