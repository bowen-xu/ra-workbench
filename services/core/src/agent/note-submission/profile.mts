// Original note_submission/profile.rs, c54f796: single shared instruction-profile identity and errors.
import type { InstructionConfigPatch, InstructionConfigSnapshot } from '@research-assistant/agent-core/config';
import type { InstructionFragment } from '@research-assistant/agent-core/instructions';
import type { SubmissionInput } from '@research-assistant/agent-core/submission';
import * as snapshot from '../config/profile-snapshot.mts';
import { ProfileKind } from '../config/profiles.mts';
import { validate as validateSkills } from '../skills/application.mts';
import type { Resource } from './source.mts';
import { Error } from '../note-submission.mts';

function identity(resource: Resource): readonly [ProfileKind, string] {
  return resource.kind === 'page' ? [ProfileKind.Note, 'note:' + resource.id()] : [ProfileKind.ReadingNote, 'reading-note:' + resource.id()];
}

export async function freeze(root: string, resource: Resource, overrides: readonly [
  InstructionConfigPatch | null,
  InstructionConfigPatch | null
]): Promise<readonly [InstructionFragment[], InstructionConfigSnapshot[]]> {
  const [kind, scope] = identity(resource);
  try {
    return await snapshot.freeze(root, kind, scope, overrides);
  } catch {
    throw new Error('ProfileUnavailable');
  }
}

export function validate(input: SubmissionInput, resource: Resource): void {
  const [kind, scope] = identity(resource);
  try {
    validateSkills(input);
    snapshot.validate(input, kind, scope);
  } catch {
    throw new Error('InvalidInput');
  }
}
