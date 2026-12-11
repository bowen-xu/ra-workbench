// Original config/profiles.rs: named user instructions never select an execution policy.
import { DEFAULT_INSTRUCTION_BYTES, MAX_INSTRUCTION_BYTES } from '@research-assistant/agent-core/config';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { ConfigReadError, readUserDocument } from '../config.mts';

export interface UserProfile {
  text: string;
  max_bytes: bigint;
}
const userShape: Shape = {
  kind: 'struct',
  denyUnknown: true,
  fields: {
    text: { shape: { kind: 'string' } },
    max_bytes: { shape: { kind: 'usize' }, default: BigInt(DEFAULT_INSTRUCTION_BYTES) },
  },
};
export const ProfilesSerde = defineSerde<{
  reading: UserProfile | null;
  note: UserProfile | null;
  reading_note: UserProfile | null;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: Object.fromEntries(['reading', 'note', 'reading_note'].map(key => [key, { shape: { kind: 'option', item: userShape }, default: null }])),
});
export const ProfileKind = {
  Reading: 'Reading',
  Note: 'Note',
  ReadingNote: 'ReadingNote',
} as const;
export type ProfileKind = typeof ProfileKind[keyof typeof ProfileKind];

export function sourceId(kind: ProfileKind): string {
  return 'agent/config.toml#profiles.' + ({
    Reading: 'reading',
    Note: 'note',
    ReadingNote: 'reading_note',
  }[kind]);
}

export class Profiles {
  constructor(readonly reading: UserProfile | null = null, readonly note: UserProfile | null = null, readonly reading_note: UserProfile | null = null) { }
  static fromWire(value: {
    reading: UserProfile | null;
    note: UserProfile | null;
    reading_note: UserProfile | null;
  }): Profiles {
    return new Profiles(value.reading, value.note, value.reading_note);
  }
  isEmpty(): boolean {
    return this.reading === null && this.note === null && this.reading_note === null;
  }
  validate(): void {
    for (const profile of [this.reading, this.note, this.reading_note]) {
      if (profile !== null && (profile.max_bytes > BigInt(MAX_INSTRUCTION_BYTES) || profile.text.includes('\0'))) {
        throw new ConfigReadError('Invalid');
      }
    }
  }
}

export async function readUserProfile(root: string, kind: ProfileKind): Promise<readonly [UserProfile, string] | null> {
  const saved = await readUserDocument(root);
  if (saved === null)
    return null;
  const profile = kind === 'Reading' ? saved[0].profiles.reading : kind === 'Note' ? saved[0].profiles.note : saved[0].profiles.reading_note;
  return profile === null ? null : [profile, saved[1]];
}
