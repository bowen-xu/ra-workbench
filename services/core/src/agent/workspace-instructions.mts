// Original agent/workspace_instructions, c54f796: trusted source selection freezes instructions, not disclosure grants.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { InstructionConfigPatchSerde, DEFAULT_INSTRUCTION_BYTES, resolveInstructionConfig, validateSnapshots, type ConfigLayer, type ConfigTier, type InstructionConfigPatch, type InstructionConfigSnapshot, type ResolvedInstructionConfig } from '@research-assistant/agent-core/config';
import { assembleInstructions, type InstructionFragment } from '@research-assistant/agent-core/instructions';
import { selectExplicit } from '@research-assistant/agent-core/skills/selection';
import type { SubmissionSkill } from '@research-assistant/agent-core/skills';
import type { ContextText } from '@research-assistant/agent-core/submission';
import { compareRustStrings } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../storage/connection.mts';
import { InstructionReadError, readProjectInstructionScopesWithFallbacks, type InstructionAuthorization } from './instructions.mts';
import { ConfigReadError, readLayer, readUserLayer } from './config.mts';
import { read as readTrust, isTrusted } from './repository/instruction-trust.mts';
import type { ConfirmedWorkspace } from './repository/execution-workspaces.mts';
import { discoverUnder } from './skills/discovery.mts';
import type { SourceDirectory } from './workspace-resources.mts';

export class TrustedContext {
  constructor(readonly instructions: readonly InstructionFragment[] = [], readonly instructionConfigs: readonly InstructionConfigSnapshot[] = [], readonly skills: readonly SubmissionSkill[] = []) { }
}

export interface InstructionEnvironment {
  workspaceDirectory: string;
  userConfiguration: string;
  sourceDirectory: SourceDirectory | null;
  environmentKind?: string;
}

interface Components {
  root: string;
  entries: string[];
}
/** The original lexical path operations retain '..'; they never resolve through workspace/source links. */
function components(value: string): Components {
  const root = path.parse(value).root;
  const raw = value.slice(root.length).split(path.sep === '\\' ? /[\\/]/u : '/');
  return {
    root,
    entries: raw.filter((part, index) => part !== '' && (part !== '.' || root === '' && index === 0)),
  };
}

function format(value: Components): string {
  return value.root + value.entries.join(path.sep);
}

function normalized(value: string): string {
  return format(components(value));
}

function parent(value: string): string {
  const parsed = components(value);
  if (parsed.entries.length === 0)
    return '';
  return format({ root: parsed.root, entries: parsed.entries.slice(0, -1) });
}

function startsWith(value: string, ancestor: string): boolean {
  const a = components(value), b = components(ancestor);
  return a.root === b.root && b.entries.length <= a.entries.length && b.entries.every((part, index) => part === a.entries[index]);
}

function stripPrefix(value: string, prefix: string): string {
  if (!startsWith(value, prefix))
    throw new InstructionReadError('InvalidScope');
  return components(value).entries.slice(components(prefix).entries.length).join(path.sep);
}

function joinLexical(base: string, tail: string): string {
  if (components(tail).root !== '')
    return tail;
  return base === '' ? tail : tail === '' ? base : base + (base.endsWith(path.sep) ? '' : path.sep) + tail;
}

function comparePaths(left: string, right: string): number {
  const ranked = (value: string) => {
    const parsed = components(value);
    return [
      ...(parsed.root === '' ? [] : [{ rank: 1, value: parsed.root }]),
      ...parsed.entries.map(value => ({ rank: value === '.' ? 2 : value === '..' ? 3 : 4, value })),
    ];
  };
  const a = ranked(left), b = ranked(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const result = a[index]!.rank - b[index]!.rank || compareRustStrings(a[index]!.value, b[index]!.value);
    if (result !== 0)
      return result;
  }
  return a.length - b.length;
}

function configError(cause: unknown): InstructionReadError {
  return cause instanceof ConfigReadError && cause.kind === 'Read' ? cause.original! : new InstructionReadError('InvalidScope');
}

export async function materializeIn(db: Connection, environment: InstructionEnvironment, workspaceResource: string, sources: readonly ContextText[], userText: string, overrides: readonly [
  InstructionConfigPatch | null,
  InstructionConfigPatch | null
], confirmed: ConfirmedWorkspace): Promise<TrustedContext> {
  const { workspaceDirectory, userConfiguration, sourceDirectory } = environment;
  const overrideLayers: ConfigLayer[] = [];
  const tiers = ['session', 'turn'] as const;
  for (const [index, patch] of overrides.entries()) {
    if (patch !== null) {
      let encoded;
      try {
        encoded = InstructionConfigPatchSerde.encode(patch);
      } catch {
        throw new InstructionReadError('InvalidScope');
      }
      const tier = tiers[index]!;
      overrideLayers.push({
        origin: {
          tier,
          source_id: tier === 'session' ? 'submission:session' : 'submission:turn',
          revision: createHash('sha256').update(encoded).digest('hex'),
        },
        instructions: patch,
      });
    }
  }
  try {
    resolveInstructionConfig(overrideLayers);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
  let trust;
  try {
    trust = await readTrust(db, workspaceResource, confirmed);
  } catch {
    throw new InstructionReadError('Unavailable');
  }
  if (trust === null || !trust.granted) {
    if (overrideLayers.length !== 0)
      throw new InstructionReadError('Unauthorized');
    return new TrustedContext();
  }
  if (sourceDirectory === null)
    throw new InstructionReadError('Unavailable');
  let located;
  try {
    located = sourceDirectory(workspaceDirectory, workspaceResource);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
  let container;
  try {
    container = await realpath(workspaceDirectory);
  } catch {
    throw new InstructionReadError('Unavailable');
  }
  const root = joinLexical(container, stripPrefix(located, workspaceDirectory));
  const scopes = [...new Set(sources.map(source => normalized(parent(source.resourceId))))].sort(comparePaths);
  const authorize: InstructionAuthorization = async (identity) => {
    let trusted;
    try {
      trusted = await isTrusted(db, workspaceResource, identity, confirmed);
    } catch {
      throw new InstructionReadError('Unavailable');
    }
    if (!trusted)
      throw new InstructionReadError('Unauthorized');
  };
  const directories = [''];
  for (const scope of scopes) {
    const parsed = components(scope);
    let current = parsed.root;
    for (const component of parsed.entries) {
      current = joinLexical(current, component);
      directories.push(current);
    }
  }
  const orderedDirectories = [...new Set(directories)].sort((a, b) => components(a).entries.length + Number(components(a).root !== '') - components(b).entries.length - Number(components(b).root !== '') || comparePaths(a, b));
  const configLayers: [string, ConfigLayer][] = [];
  for (const [index, directory] of orderedDirectories.entries()) {
    let layer;
    try {
      layer = await readLayer(root, joinLexical(directory, '.research-assistant/agent.toml'), index === 0 ? 'workspace' : 'directory', authorize);
    } catch (cause) {
      throw configError(cause);
    }
    if (layer !== null)
      configLayers.push([directory, layer]);
  }
  const layers: ConfigLayer[] = [{
      origin: {
        tier: 'application',
        source_id: 'builtin:instructions',
        revision: '1',
      },
      instructions: { max_bytes: DEFAULT_INSTRUCTION_BYTES, fallback_filenames: [] },
    }];
  let user;
  try {
    user = await readUserLayer(userConfiguration);
  } catch (cause) {
    throw configError(cause);
  }
  if (user !== null)
    layers.push(user);
  const environmentId = `${environment.environmentKind ?? 'workspace'}:${workspaceResource}`;
  const snapshots: InstructionConfigSnapshot[] = [];
  const configs = new Map<string, ResolvedInstructionConfig>();
  // Resolve each root-to-directory chain independently; sibling settings never bleed across chains.
  for (const directory of orderedDirectories) {
    const scopeLayers = [
      ...layers,
      ...configLayers.filter(([ancestor]) => startsWith(directory, ancestor)).map(([, layer]) => layer),
      ...overrideLayers,
    ];
    let config;
    try {
      config = resolveInstructionConfig(scopeLayers);
    } catch {
      throw new InstructionReadError('InvalidScope');
    }
    configs.set(directory, config);
    snapshots.push({
      environment_id: directory === '' ? environmentId : environmentId + '/directory:' + directory,
      layers: scopeLayers,
    });
  }
  try {
    validateSnapshots(snapshots);
  } catch {
    throw new InstructionReadError('Budget');
  }
  const documents = await readProjectInstructionScopesWithFallbacks(root, scopes, environmentId, scope => {
    const config = configs.get(normalized(scope));
    if (config === undefined)
      throw new InstructionReadError('InvalidScope');
    return config.fallback_filenames.value;
  }, authorize);
  let remaining = [...configs.values()].reduce((maximum, config) => config.max_bytes.value > maximum ? config.max_bytes.value : maximum, 0n);
  const consumed: [string, bigint][] = [];
  const instructions: InstructionFragment[] = [];
  for (const document of documents) {
    const scope = document.scope_id === '.' ? '' : normalized(document.scope_id);
    const config = configs.get(scope);
    if (config === undefined)
      throw new InstructionReadError('InvalidScope');
    const ancestorBytes = consumed.filter(([ancestor]) => startsWith(scope, ancestor)).reduce((total, [, bytes]) => total + bytes, 0n);
    const available = config.max_bytes.value > ancestorBytes ? config.max_bytes.value - ancestorBytes : 0n;
    const budget = available < remaining ? available : remaining;
    const originalBytes = BigInt(Buffer.byteLength(document.text));
    let fragments;
    try {
      fragments = assembleInstructions([document], budget);
    } catch {
      throw new InstructionReadError('InvalidScope');
    }
    const spent = originalBytes < budget ? originalBytes : budget;
    remaining = remaining > spent ? remaining - spent : 0n;
    consumed.push([scope, originalBytes]);
    instructions.push(...fragments);
  }
  let catalog;
  try {
    catalog = await discoverUnder(root, '.agents/skills', environmentId, 8, authorize);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
  if (catalog.rejected.length !== 0) {
    throw new InstructionReadError('InvalidScope');
  }
  let skills;
  try {
    skills = selectExplicit(catalog.skills, userText);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
  return new TrustedContext(instructions, snapshots, skills);
}
