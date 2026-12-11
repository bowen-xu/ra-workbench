// Port of agent-core/src/config.rs at Workbench c54f796.
// Adapted from OpenAI Codex config/src/{merge,state}.rs at e363b08c9175ac1cbe5893615dd2cb9ddf95043b.
// Copyright 2025 OpenAI, Apache-2.0. See third-party/codex/{LICENSE,NOTICE}.
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { candidateFilenames } from './instructions.mts';
import { utf8Length, validIdentity } from './primitives.mts';

export { ConfigTierSerde, ConfigOriginSerde, InstructionConfigPatchSerde, ConfigLayerSerde, InstructionConfigSnapshotSerde, ResolvedSettingSerde, ResolvedInstructionConfigSerde } from './config.wire.mts';
export const DEFAULT_INSTRUCTION_BYTES = 32n * 1024n;
export const MAX_INSTRUCTION_BYTES = 1024n * 1024n;
const TIERS = ['application', 'user', 'workspace', 'directory', 'session', 'turn'] as const;
export type ConfigTier = typeof TIERS[number];

export interface ConfigOrigin {
  readonly tier: ConfigTier;
  readonly source_id: string;
  readonly revision: string;
}

export interface InstructionConfigPatch {
  readonly max_bytes: bigint | null;
  readonly fallback_filenames: readonly string[] | null;
}

export interface ConfigLayer {
  readonly origin: ConfigOrigin;
  readonly instructions: InstructionConfigPatch;
}

export interface InstructionConfigSnapshot {
  readonly environment_id: string;
  readonly layers: readonly ConfigLayer[];
}

export interface ResolvedSetting<T> {
  readonly value: T;
  readonly origin: ConfigOrigin | null;
}

export interface ResolvedInstructionConfig {
  readonly max_bytes: ResolvedSetting<bigint>;
  readonly fallback_filenames: ResolvedSetting<readonly string[]>;
}

export class ConfigError extends Error {
  readonly code: 'InvalidLayer' | 'InvalidSetting';
  constructor(code: ConfigError['code']) {
    super(code === 'InvalidLayer' ? 'configuration layer order or identity is invalid'
      : 'configuration exceeds its bounded setting limits');
    this.name = 'ConfigError';
    this.code = code;
  }
}
/** Inputs retain their original snake_case Serde representation and integer width. */
export function validateSnapshots(snapshots: readonly InstructionConfigSnapshot[]): void {
  const environments = new Set<string>();
  if (snapshots.length > 64)
    throw new ConfigError('InvalidLayer');
  let layerCount = 0;
  for (const snapshot of snapshots) {
    layerCount += snapshot.layers.length;
    if (layerCount > 256 || !validIdentity(snapshot.environment_id) || environments.has(snapshot.environment_id)) {
      throw new ConfigError('InvalidLayer');
    }
    environments.add(snapshot.environment_id);
    resolveInstructionConfig(snapshot.layers);
  }
  try {
    const serialized = snapshots.map(snapshot => ({
      environment_id: snapshot.environment_id,
      layers: snapshot.layers.map(layer => ({
        origin: { ...layer.origin },
        instructions: {
          max_bytes: layer.instructions.max_bytes,
          fallback_filenames: layer.instructions.fallback_filenames === null
            ? null : [...layer.instructions.fallback_filenames],
        },
      })),
    }));
    if (encodeJsonValue(serialized).length > 1024 * 1024) {
      throw new ConfigError('InvalidSetting');
    }
  } catch (cause) {
    if (cause instanceof ConfigError)
      throw cause;
    throw new ConfigError('InvalidSetting');
  }
}
/** Reject bad shadowed layers and order mistakes without sorting the saved inputs. */
export function resolveInstructionConfig(layers: readonly ConfigLayer[]): ResolvedInstructionConfig {
  if (layers.length > 256)
    throw new ConfigError('InvalidLayer');
  const identities = new Set<string>();
  let previous: number | undefined;
  let max_bytes: ResolvedSetting<bigint> = { value: DEFAULT_INSTRUCTION_BYTES, origin: null };
  let fallback_filenames: ResolvedSetting<readonly string[]> = { value: [], origin: null };
  for (const layer of layers) {
    const origin = layer.origin;
    const tier = TIERS.indexOf(origin.tier);
    const identity = JSON.stringify([origin.tier, origin.source_id]);
    if (!validIdentity(origin.source_id) || !validIdentity(origin.revision)
      || previous !== undefined && previous > tier || identities.has(identity)) {
      throw new ConfigError('InvalidLayer');
    }
    previous = tier;
    identities.add(identity);
    if (layer.instructions.max_bytes !== null) {
      const value = layer.instructions.max_bytes;
      if (value > MAX_INSTRUCTION_BYTES)
        throw new ConfigError('InvalidSetting');
      max_bytes = { value, origin: { ...origin } };
    }
    if (layer.instructions.fallback_filenames !== null) {
      const value = layer.instructions.fallback_filenames;
      if (value.length > 64 || value.some(name => utf8Length(name) > 255n)) {
        throw new ConfigError('InvalidSetting');
      }
      try {
        candidateFilenames(value);
      } catch {
        throw new ConfigError('InvalidSetting');
      }
      fallback_filenames = { value: [...value], origin: { ...origin } };
    }
  }
  return { max_bytes, fallback_filenames };
}
