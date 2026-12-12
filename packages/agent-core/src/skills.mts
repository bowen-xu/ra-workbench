// Port of skills.rs, Workbench c54f796; adapted OpenAI Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
import { SkillError, validateSkillIdentity } from '@research-assistant/agent-api';
import type { SkillIdentity } from '@research-assistant/agent-api';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { CatalogEntrySerde, SubmissionSkillSerde } from './skills.wire.mts';
import type { SkillDescriptor, SubmissionSkill } from './skills.wire.mts';
import { hasControl, rustTrim, utf8Length } from './primitives.mts';

export type { SkillIdentity, SkillErrorCode } from '@research-assistant/agent-api';
export { SkillError } from '@research-assistant/agent-api';
export { SkillIdentitySerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
export type { SkillDescriptor, SubmissionSkill, CatalogEntry } from './skills.wire.mts';
export { SkillDescriptorSerde, SubmissionSkillSerde, CatalogEntrySerde } from './skills.wire.mts';
export * as instructions from './skills/instructions.mts';
export * as selection from './skills/selection.mts';

export interface SkillCatalog {
  readonly model_text: string;
  readonly omitted: readonly SkillIdentity[];
}

export interface LoadedSkill {
  readonly identity: SkillIdentity;
  readonly body: string;
}

export function sameSkillIdentity(a: SkillIdentity, b: SkillIdentity): boolean {
  return a.environment_id === b.environment_id && a.source_id === b.source_id && a.revision === b.revision;
}

export function validateSkillDescriptor(skill: SkillDescriptor): void {
  validateSkillIdentity(skill.identity);
  if (rustTrim(skill.name) === '' || utf8Length(skill.name) > 256n || hasControl(skill.name)
    || rustTrim(skill.description) === '' || utf8Length(skill.description) > 65536n || skill.description.includes('\0')) {
    throw new SkillError('Invalid');
  }
}
const skillsSerde = defineSerde<readonly SubmissionSkill[]>({ kind: 'array', item: { kind: 'ref', resolve: () => SubmissionSkillSerde.shape } });

export function validateSubmissionSkills(skills: readonly SubmissionSkill[]): bigint {
  if (skills.length > 256)
    throw new SkillError('Invalid');
  renderCatalog(skills.map(skill => skill.descriptor), 2n);
  let size = 0n;
  try {
    if (skills.length !== 0)
      size = BigInt(skillsSerde.encode(skills).length);
  } catch {
    throw new SkillError('Invalid');
  }
  if (size > 2n * 1024n * 1024n)
    throw new SkillError('Budget');
  return size;
}

export function renderCatalog(skills: readonly SkillDescriptor[], maxBytes: bigint): SkillCatalog {
  if (maxBytes < 2n || maxBytes > 65536n)
    throw new SkillError('Budget');
  if (skills.length > 256)
    throw new SkillError('Invalid');
  const identities = new Set<string>();
  let descriptionBytes = 0n;
  for (const skill of skills) {
    validateSkillDescriptor(skill);
    descriptionBytes += utf8Length(skill.description);
    const key = JSON.stringify([skill.identity.environment_id, skill.identity.source_id]);
    if (descriptionBytes > 1024n * 1024n || identities.has(key)) {
      throw new SkillError('Invalid');
    }
    identities.add(key);
  }
  let modelText = '[', included = 0;
  const omitted: SkillIdentity[] = [];
  for (const skill of skills) {
    const description = [...skill.description].slice(0, 1024).join('');
    let encoded: string;
    try {
      encoded = new TextDecoder().decode(CatalogEntrySerde.encode({
        skill: { ...skill, description },
        description_truncated: utf8Length(description) < utf8Length(skill.description),
      }));
    } catch {
      throw new SkillError('Invalid');
    }
    if (utf8Length(modelText) + BigInt(included > 0) + utf8Length(encoded) + 1n > maxBytes) {
      omitted.push(structuredClone(skill.identity));
      continue;
    }
    if (included > 0)
      modelText += ',';
    modelText += encoded;
    included++;
  }
  return { model_text: modelText + ']', omitted };
}

export function renderSubmissionCatalog(skills: readonly SubmissionSkill[], maxBytes: bigint): SkillCatalog {
  validateSubmissionSkills(skills);
  const ordered = [
    ...skills.filter(skill => skill.explicit),
    ...skills.filter(skill => !skill.explicit && skill.descriptor.allow_implicit_invocation),
  ].map(skill => skill.descriptor);
  const catalog = renderCatalog(ordered, maxBytes);
  if (skills.some(skill => skill.explicit && catalog.omitted.some(id => sameSkillIdentity(id, skill.descriptor.identity)))) {
    throw new SkillError('Budget');
  }
  return catalog;
}

export function acceptLoadedSkill(selected: SkillDescriptor, loaded: LoadedSkill, explicit: boolean, maxBytes: bigint): LoadedSkill {
  validateSkillDescriptor(selected);
  validateSkillIdentity(loaded.identity);
  if (!explicit && !selected.allow_implicit_invocation) {
    throw new SkillError('ExplicitRequired');
  }
  if (!sameSkillIdentity(selected.identity, loaded.identity)) {
    throw new SkillError('Stale');
  }
  if (maxBytes > 1024n * 1024n || utf8Length(loaded.body) > maxBytes) {
    throw new SkillError('Budget');
  }
  if (rustTrim(loaded.body) === '' || loaded.body.includes('\0')) {
    throw new SkillError('Invalid');
  }
  return loaded;
}
