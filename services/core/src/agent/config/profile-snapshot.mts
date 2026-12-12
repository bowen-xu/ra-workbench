// Original config/profile_snapshot.rs: frozen non-file host profiles, independent of evidence/permissions.
import { createHash } from 'node:crypto';
import { InstructionConfigPatchSerde, resolveInstructionConfig, type ConfigLayer, type InstructionConfigPatch, type InstructionConfigSnapshot } from '@research-assistant/agent-core/config';
import { assembleInstructions, type InstructionFragment } from '@research-assistant/agent-core/instructions';
import type { SubmissionInput } from '@research-assistant/agent-core/submission';
import { readUserProfile, sourceId, type ProfileKind } from './profiles.mts';

export class Error extends globalThis.Error {
  constructor(readonly kind: 'ProfileUnavailable' | 'InvalidInput') {
    super(kind === 'ProfileUnavailable' ? 'instruction profile unavailable' : 'invalid instruction profile snapshot');
  }
}
const revision = (patch: InstructionConfigPatch): string => {
  try {
    return createHash('sha256').update(InstructionConfigPatchSerde.encode(patch)).digest('hex');
  } catch {
    throw new Error('InvalidInput');
  }
};
const debugTier = (tier: string): string => tier.slice(0, 1).toUpperCase() + tier.slice(1);

export async function freeze(root: string, kind: ProfileKind, scope: string, overrides: readonly [
  InstructionConfigPatch | null,
  InstructionConfigPatch | null
]): Promise<readonly [InstructionFragment[], InstructionConfigSnapshot[]]> {
  let saved;
  try {
    saved = await readUserProfile(root, kind);
  } catch {
    throw new Error('ProfileUnavailable');
  }
  if (saved === null)
    return [[], []];
  const [profile, hash] = saved;
  const layers: ConfigLayer[] = [{
      origin: {
        tier: 'user',
        source_id: sourceId(kind),
        revision: hash,
      },
      instructions: { max_bytes: profile.max_bytes, fallback_filenames: null },
    }];
  for (const [index, tier] of (['session', 'turn'] as const).entries()) {
    const patch = overrides[index];
    if (patch !== null && patch !== undefined) {
      layers.push({
        origin: {
          tier,
          source_id: 'profile:' + debugTier(tier),
          revision: revision(patch),
        },
        instructions: patch,
      });
    }
  }
  let budget;
  try {
    budget = resolveInstructionConfig(layers).max_bytes.value;
  } catch {
    throw new Error('InvalidInput');
  }
  let fragments;
  try {
    fragments = assembleInstructions([{
        environment_id: scope,
        scope_id: scope,
        source_id: sourceId(kind),
        revision: hash,
        text: profile.text,
      }], budget);
  } catch {
    throw new Error('ProfileUnavailable');
  }
  return [fragments, [{ environment_id: scope, layers }]];
}

export function validate(input: SubmissionInput, kind: ProfileKind, scope: string): void {
  if (input.instructions.length === 0 && input.instructionConfigs.length === 0) {
    return;
  }
  if (input.instructions.length !== 1 || input.instructionConfigs.length !== 1) {
    throw new Error('InvalidInput');
  }
  const fragment = input.instructions[0]!;
  const config = input.instructionConfigs[0]!;
  const layer = config.layers[0];
  if (layer === undefined)
    throw new Error('InvalidInput');
  for (const override of config.layers.slice(1)) {
    if (!['session', 'turn'].includes(override.origin.tier) || override.origin.source_id !== 'profile:' + debugTier(override.origin.tier) || override.origin.revision !== revision(override.instructions)) {
      throw new Error('InvalidInput');
    }
  }
  let budget;
  try {
    budget = resolveInstructionConfig(config.layers).max_bytes.value;
  } catch {
    throw new Error('InvalidInput');
  }
  if (fragment.environmentId !== scope || fragment.scopeId !== scope || fragment.sourceId !== sourceId(kind) || config.environment_id !== scope || layer.origin.tier !== 'user' || layer.origin.source_id !== sourceId(kind) || layer.origin.revision !== fragment.revision || fragment.revision.length !== 64 || !/^[0-9a-f]+$/.test(fragment.revision) || layer.instructions.fallback_filenames !== null || fragment.originalBytes > 65536n || layer.instructions.max_bytes === null || BigInt(Buffer.byteLength(fragment.text)) > budget) {
    throw new Error('InvalidInput');
  }
}
