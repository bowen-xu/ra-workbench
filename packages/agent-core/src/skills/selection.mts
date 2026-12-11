// Port of skills/selection.rs, Codex e363b08c injection.rs, Apache-2.0, Copyright 2025 OpenAI.
import { SkillError, renderCatalog, sameSkillIdentity } from '../skills.mts';
import type { SkillDescriptor, SubmissionSkill } from '../skills.mts';
import type { UserInput } from '../user-input.mts';
import { utf8Length } from '../primitives.mts';

export function selectInputs(catalog: readonly SkillDescriptor[], text: string, input: readonly UserInput[]): SubmissionSkill[] {
  const selected = selectExplicit(catalog, text);
  for (const item of input) {
    if (item.type !== 'skill')
      continue;
    const index = selected.findIndex(skill => sameSkillIdentity(skill.descriptor.identity, item.identity) && skill.descriptor.name === item.name);
    const existing = selected[index];
    if (existing !== undefined)
      selected[index] = { ...existing, explicit: true };
  }
  const position = (skill: SubmissionSkill): number => {
    const index = input.findIndex(item => item.type === 'skill' && sameSkillIdentity(item.identity, skill.descriptor.identity));
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return selected.sort((a, b) => position(a) - position(b));
}
const ENV = new Set([
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "PWD",
  "OLDPWD",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "TERM",
  "XDG_CONFIG_HOME",
]);
const nameByte = (byte: number): boolean => byte >= 48 && byte <= 57 || byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || [95, 45, 58].includes(byte);

export function selectExplicit(skills: readonly SkillDescriptor[], text: string): SubmissionSkill[] {
  if (utf8Length(text) > 1024n * 1024n)
    throw new SkillError('Budget');
  renderCatalog(skills, 2n);
  const names = new Set<string>();
  const paths = new Set<string>();
  const bytes = new TextEncoder().encode(text);
  const decode = new TextDecoder();
  let index = 0;
  while (index < bytes.length) {
    if (bytes[index] !== 36) {
      index++;
      continue;
    }
    const start = index + 1;
    let end = start;
    while (end < bytes.length && nameByte(bytes[end] ?? 0))
      end++;
    if (start === end) {
      index++;
      continue;
    }
    const name = decode.decode(bytes.subarray(start, end));
    if (index > 0 && bytes[index - 1] === 91 && bytes[end] === 93 && bytes[end + 1] === 40) {
      const targetStart = end + 2, targetEnd = bytes.indexOf(41, targetStart);
      if (targetEnd === -1)
        break;
      const target = decode.decode(bytes.subarray(targetStart, targetEnd));
      if (!ENV.has(name) && !target.includes('://')) {
        paths.add(target);
      } else if (!ENV.has(name) && target.startsWith('skill://'))
        paths.add(target.slice(8));
      index = targetEnd + 1;
    } else {
      if (!ENV.has(name))
        names.add(name);
      index = end;
    }
  }
  const nameCounts = count(skills.map(skill => skill.name));
  const pathCounts = count(skills.map(skill => skill.identity.source_id));
  return skills.map(descriptor => ({
    descriptor: structuredClone(descriptor),
    explicit: names.has(descriptor.name) && nameCounts.get(descriptor.name) === 1
      || paths.has(descriptor.identity.source_id) && pathCounts.get(descriptor.identity.source_id) === 1,
  }));
}

export function selectExplicitSources(skills: readonly SkillDescriptor[], sourceIds: readonly string[]): SubmissionSkill[] {
  if (sourceIds.length > 256 || sourceIds.some(source => source === '' || utf8Length(source) > 1024n)) {
    throw new SkillError('Invalid');
  }
  renderCatalog(skills, 2n);
  const requested = new Set(sourceIds);
  const counts = count(skills.map(skill => skill.identity.source_id));
  return skills.map(descriptor => ({
    descriptor: structuredClone(descriptor),
    explicit: requested.has(descriptor.identity.source_id)
      && counts.get(descriptor.identity.source_id) === 1,
  }));
}

function count(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values)
    counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}
