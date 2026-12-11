import { tomlJsonValue } from './config/toml-json.mts';
// Original core/agent/config.rs, c54f796: application TOML layers, no credential/model-facing paths.
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseToml } from 'smol-toml';
import { parseForESLint, traverseNodes } from 'toml-eslint-parser';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { InstructionConfigPatchSerde, resolveInstructionConfig, type ConfigTier, type ConfigLayer, type InstructionConfigPatch } from '@research-assistant/agent-core/config';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { InstructionReadError, Directory, type InstructionAuthorization } from './instructions.mts';
import { readBoundedFile } from './instructions/directory.mts';
import { Profiles, ProfilesSerde } from './config/profiles.mts';
import { SkillsConfig, SkillsConfigSerde } from './config/skills.mts';

export * as profiles from './config/profiles.mts';
export * as profileSnapshot from './config/profile-snapshot.mts';
export * as skills from './config/skills.mts';
export const MAX_CONFIG_BYTES = 64 * 1024;

export class ConfigReadError extends Error {
  constructor(readonly kind: 'Read' | 'Invalid', readonly original?: InstructionReadError) {
    super(kind === 'Read' ? 'configuration source cannot be read' : 'configuration schema or setting is invalid');
  }
}

export interface ConfigOverride {
  maxBytes: bigint | null;
  fallbackFilenames: readonly string[] | null;
}
export const ConfigOverrideSerde = defineSerde<ConfigOverride>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    maxBytes: { shape: { kind: 'option', item: { kind: 'usize' } }, default: null },
    fallbackFilenames: {
      shape: { kind: 'option', item: { kind: 'array', item: { kind: 'string' } } },
      default: null,
    },
  },
});

export function intoPatch(value: ConfigOverride): InstructionConfigPatch {
  return { max_bytes: value.maxBytes, fallback_filenames: value.fallbackFilenames };
}

export interface ConfigDocument {
  schema_version: number;
  instructions: InstructionConfigPatch;
  profiles: Profiles;
  skills: SkillsConfig;
  features: {
    remote_compaction_v2: boolean | null;
  };
}
const defaultPatch = { max_bytes: null, fallback_filenames: null };
const featureShape: Shape = {
  kind: 'struct',
  denyUnknown: true,
  fields: { remote_compaction_v2: { shape: { kind: 'option', item: { kind: 'bool' } }, default: null } },
};
const DocumentSerde = defineSerde<Omit<ConfigDocument, 'profiles' | 'skills'> & {
  profiles: Parameters<typeof Profiles.fromWire>[0];
  skills: Parameters<typeof SkillsConfig.fromWire>[0];
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schema_version: { shape: { kind: 'u32' } },
    instructions: {
      shape: { kind: 'ref', resolve: () => InstructionConfigPatchSerde.shape },
      default: defaultPatch,
    },
    profiles: { shape: { kind: 'ref', resolve: () => ProfilesSerde.shape }, default: {} },
    skills: { shape: { kind: 'ref', resolve: () => SkillsConfigSerde.shape }, default: {} },
    features: { shape: featureShape, default: {} },
  },
});

export function decodeDocument(text: string): ConfigDocument {
  try {
    // Keep the original TOML grammar and signed 64-bit integer domain before JSON conversion.
    const { ast } = parseForESLint(text, { tomlVersion: '1.0' });
    traverseNodes(ast, {
      enterNode(node) {
        if (node.type === 'TOMLValue' && node.kind === 'integer' && (node.bigint > 9223372036854775807n || node.bigint < -9223372036854775808n)) {
          throw new ConfigReadError('Invalid');
        }
      },
      leaveNode() { },
    });
    const parsed = DocumentSerde.decode(encodeJsonValue(tomlJsonValue(parseToml(text, { integersAsBigInt: true }))));
    return {
      ...parsed,
      profiles: Profiles.fromWire(parsed.profiles),
      skills: SkillsConfig.fromWire(parsed.skills),
    };
  } catch {
    throw new ConfigReadError('Invalid');
  }
}

export async function readUserLayer(root: string): Promise<ConfigLayer | null> {
  const saved = await readUserDocument(root);
  return saved === null ? null : {
    origin: {
      tier: 'user',
      source_id: 'agent/config.toml',
      revision: saved[1],
    },
    instructions: saved[0].instructions,
  };
}

export async function remoteCompactionV2(root: string): Promise<boolean> {
  return (await readUserDocument(root))?.[0].features.remote_compaction_v2 ?? true;
}

export async function freezeRemoteCompaction(root: string, model: ModelIdentity): Promise<boolean | null> {
  return model.providerId === 'openai' ? remoteCompactionV2(root) : null;
}

export async function readUserDocument(root: string): Promise<readonly [ConfigDocument, string] | null> {
  if (!isAbsolute(root)) {
    throw new ConfigReadError('Read', new InstructionReadError('InvalidScope'));
  }
  let metadata;
  try {
    metadata = await lstat(root);
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') {
      return null;
    }
    throw new ConfigReadError('Read', new InstructionReadError('Unavailable'));
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new ConfigReadError('Read', new InstructionReadError('InvalidScope'));
  }
  let canonical;
  try {
    canonical = await realpath(root);
  } catch {
    throw new ConfigReadError('Read', new InstructionReadError('Unavailable'));
  }
  if (process.platform === 'win32') {
    try {
      await lstat(join(canonical, 'agent/config.toml'));
    } catch (cause) {
      if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'ENOENT') {
        return null;
      }
      throw new ConfigReadError('Read', new InstructionReadError('Unavailable'));
    }
    throw new ConfigReadError('Read', new InstructionReadError('UnsupportedPlatform'));
  }
  return readDocument(canonical, 'agent/config.toml', () => { });
}

export async function readLayer(root: string, relative: string, tier: ConfigTier, authorize: InstructionAuthorization): Promise<ConfigLayer | null> {
  const saved = await readDocument(root, relative, authorize);
  if (saved === null)
    return null;
  const [document, revision] = saved;
  if (tier !== 'user' && (!document.profiles.isEmpty() || document.features.remote_compaction_v2 !== null)) {
    throw new ConfigReadError('Invalid');
  }
  return {
    origin: {
      tier,
      source_id: relative,
      revision,
    },
    instructions: document.instructions,
  };
}

export async function readDocument(root: string, relative: string, authorize: InstructionAuthorization): Promise<readonly [ConfigDocument, string] | null> {
  let canonical;
  try {
    canonical = await realpath(root);
  } catch {
    throw new ConfigReadError('Read', new InstructionReadError('Unavailable'));
  }
  const components = relative.split('/').filter(value => value !== '' && value !== '.');
  if (!isAbsolute(root) || canonical !== root || isAbsolute(relative) || components.length === 0 || components.length > 64 || components.some(part => part === '..') || relative.includes('\0')) {
    throw new ConfigReadError('Read', new InstructionReadError('InvalidScope'));
  }
  const directories: Directory[] = [];
  let file;
  try {
    let directory = await Directory.root(root);
    directories.push(directory);
    const [device, inode] = await directory.identity();
    await authorize({
      canonicalPath: root,
      device,
      inode,
    });
    for (const component of components.slice(0, -1)) {
      const child = await directory.optionalChild(component);
      if (child === null)
        return null;
      directory = child;
      directories.push(child);
    }
    file = await directory.configFile(components.at(-1)!);
    if (file === null)
      return null;
    if ((await file.stat({ bigint: true })).size > BigInt(MAX_CONFIG_BYTES)) {
      throw new InstructionReadError('Budget');
    }
    const bytes = await readBoundedFile(file, MAX_CONFIG_BYTES + 1);
    if (bytes.length > MAX_CONFIG_BYTES)
      throw new InstructionReadError('Budget');
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new InstructionReadError('Encoding');
    }
    const document = decodeDocument(text);
    if (document.schema_version !== 1)
      throw new ConfigReadError('Invalid');
    const revision = createHash('sha256').update(bytes).digest('hex');
    try {
      resolveInstructionConfig([{
          origin: {
            tier: 'user',
            source_id: relative,
            revision,
          },
          instructions: document.instructions,
        }]);
      document.profiles.validate();
      document.skills.validate();
    } catch {
      throw new ConfigReadError('Invalid');
    }
    return [document, revision];
  } catch (cause) {
    if (cause instanceof InstructionReadError) {
      throw new ConfigReadError('Read', cause);
    }
    throw cause;
  } finally {
    await file?.close();
    for (const directory of directories.reverse())
      await directory.close();
  }
}
