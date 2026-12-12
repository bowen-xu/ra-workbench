// Original resource demand read pins package, verifies selected version before/after, and separately versions bytes.
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { validateSkillDescriptor, acceptLoadedSkill, SkillError, SkillIdentitySerde, type SkillDescriptor, type SkillIdentity } from '@research-assistant/agent-core/skills';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { InstructionReadError, type InstructionAuthorization } from '../instructions.mts';
import { Directory, readBoundedFile } from '../instructions/directory.mts';
import { openSkillDirectory, readFromDirectory, SkillReadError } from './files.mts';
import { parseDocument, SkillParseError } from '../skills.mts';
import { skillOverride } from '../../system-documents/index.mts';

export interface ResourceRequest {
  identity: SkillIdentity;
  path: string;
  expected_revision: string | null;
}
export const ResourceRequestSerde = defineSerde<ResourceRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    identity: { shape: SkillIdentitySerde.shape },
    path: { shape: { kind: 'string' } },
    expected_revision: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});

export function validateResourceRequest(request: ResourceRequest) {
  if (request.path === '' || Buffer.byteLength(request.path) > 1024 || /[\p{Cc}\\:]/u.test(request.path) || request.path.split('/').length > 32 || request.path.split('/').some(part => part === '' || part === '.' || part === '..') || request.expected_revision !== null && !/^[0-9a-f]{64}$/u.test(request.expected_revision)) {
    throw new SkillError('Invalid');
  }
}

export interface LoadedResource {
  identity: SkillIdentity;
  path: string;
  revision: string;
  text: string;
}

export async function loadResource(root: string, selected: SkillDescriptor, explicit: boolean, request: ResourceRequest, maxBytes: bigint, authorize: InstructionAuthorization): Promise<LoadedResource> {
  try {
    validateSkillDescriptor(selected);
    validateResourceRequest(request);
    validateResourceRequest(request);
    if (!sameIdentity(selected.identity, request.identity)) {
      throw new SkillError('Stale');
    }
    if (!explicit && !selected.allow_implicit_invocation) {
      throw new SkillError('ExplicitRequired');
    }
    if (maxBytes === 0n || maxBytes > 1024n * 1024n)
      throw new SkillError('Budget');
    await using package_ = await openSkillDirectory(root, selected.identity.source_id, selected.identity.environment_id, authorize);
    const checkVersion = async () => {
      let parsed = await readFromDirectory(package_, selected.identity.source_id, selected.identity.environment_id);
      if (selected.identity.environment_id === 'application') {
        let text: string | null;
        try {
          text = await skillOverride(root, selected.identity.source_id);
        } catch {
          throw new InstructionReadError('Unavailable');
        }
        if (text !== null) {
          parsed = parseDocument('application', selected.identity.source_id, selected.name, Buffer.from(text));
        }
      }
      acceptLoadedSkill(selected, parsed.loaded, explicit, 1024n * 1024n);
    };
    await checkVersion();
    let directory = await package_.optionalChild('.');
    if (!directory)
      throw new SkillReadError('NotFound');
    let bytes: Buffer;
    try {
      const parts = request.path.split('/');
      for (const part of parts.slice(0, -1)) {
        const child: Directory | null = await directory.optionalChild(part);
        if (!child)
          throw new SkillReadError('NotFound');
        await directory.close();
        directory = child;
      }
      const file = await directory.configFile(parts.at(-1)!);
      if (!file)
        throw new SkillReadError('NotFound');
      try {
        if ((await file.stat({ bigint: true })).size > maxBytes) {
          throw new SkillError('Budget');
        }
        bytes = await readBoundedFile(file, Number(maxBytes + 1n));
      } finally {
        await file.close();
      }
    } finally {
      await directory.close();
    }
    if (BigInt(bytes.length) > maxBytes)
      throw new SkillError('Budget');
    if (selected.identity.environment_id === 'application') {
      let text: string | null;
      try {
        text = await skillOverride(root, join(dirname(selected.identity.source_id), request.path));
      } catch {
        throw new InstructionReadError('Unavailable');
      }
      if (text !== null)
        bytes = Buffer.from(text);
    }
    if (BigInt(bytes.length) > maxBytes)
      throw new SkillError('Budget');
    const revision = createHash('sha256').update(bytes).digest('hex');
    if (request.expected_revision !== null && request.expected_revision !== revision) {
      throw new SkillError('Stale');
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new SkillParseError('Encoding');
    }
    if (text.includes('\0'))
      throw new SkillParseError('Invalid');
    await checkVersion();
    return {
      identity: { ...selected.identity },
      path: request.path,
      revision,
      text,
    };
  } catch (cause) {
    throw SkillReadError.from(cause);
  }
}

export function sameIdentity(left: SkillIdentity, right: SkillIdentity) {
  return left.environment_id === right.environment_id && left.source_id === right.source_id && left.revision === right.revision;
}
