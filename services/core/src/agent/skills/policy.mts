// Original agents/openai.yaml policy participates in the exact selected-skill revision.
import { createHash } from 'node:crypto';
import { parseYaml, SkillParseError, type ParsedSkill } from '../skills.mts';

export function apply(parsed: ParsedSkill, bytes: Uint8Array) {
  if (bytes.length > 65536)
    throw new SkillParseError('Budget');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new SkillParseError('Encoding');
  }
  const metadata = parseYaml(text);
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new SkillParseError('Invalid');
  }
  const policy = (metadata as {
    policy?: unknown;
  }).policy;
  let allow = true;
  if (policy !== undefined && policy !== null) {
    if (typeof policy !== 'object' || Array.isArray(policy)) {
      throw new SkillParseError('Invalid');
    }
    const value = (policy as {
      allow_implicit_invocation?: unknown;
    }).allow_implicit_invocation;
    if (value !== undefined && value !== null) {
      if (typeof value !== 'boolean')
        throw new SkillParseError('Invalid');
      allow = value;
    }
  }
  const length = Buffer.alloc(8);
  length.writeBigUInt64BE(BigInt(bytes.length));
  const revision = createHash('sha256').update('research-assistant:skill-with-policy:v1\0').update(parsed.descriptor.identity.revision).update(length).update(bytes).digest('hex');
  parsed.descriptor = {
    ...parsed.descriptor,
    allow_implicit_invocation: allow,
    identity: { ...parsed.descriptor.identity, revision },
  };
  parsed.loaded = { ...parsed.loaded, identity: { ...parsed.descriptor.identity } };
}
