// Original agent/skill_catalog_commands.rs, c54f796. Bounded metadata; no caller paths or skill bodies.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { AppStore } from '../storage/index.mts';
import { InstructionReadError } from './instructions.mts';
import { ConfigReadError } from './config.mts';
import { SkillReadError } from './skills/files.mts';
import { discover } from './skills/application.mts';
import * as rules from './config/skills.mts';
import { commandWorker } from './resource-command-worker.mts';

export interface SkillSummary {
  sourceId: string;
  name: string;
  description: string;
  revision: string;
  allowImplicitInvocation: boolean;
  enabled: boolean;
}

export interface SkillCatalogError {
  sourceId: string;
  code: string;
}

export interface SkillCatalogResponse {
  schemaVersion: number;
  environmentId: string;
  skills: SkillSummary[];
  errors: SkillCatalogError[];
}

export interface SetSkillEnabledRequest {
  sourceId: string;
  revision: string;
  enabled: boolean;
}
const string = { kind: 'string' } as const;
export const SkillSummarySerde = defineSerde<SkillSummary>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    sourceId: { shape: string },
    name: { shape: string },
    description: { shape: string },
    revision: { shape: string },
    allowImplicitInvocation: { shape: { kind: 'bool' } },
    enabled: { shape: { kind: 'bool' } },
  },
});
export const SkillCatalogErrorSerde = defineSerde<SkillCatalogError>({
  kind: 'struct',
  denyUnknown: false,
  fields: { sourceId: { shape: string }, code: { shape: string } },
});
export const SkillCatalogResponseSerde = defineSerde<SkillCatalogResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u32' } },
    environmentId: { shape: string },
    skills: { shape: { kind: 'array', item: SkillSummarySerde.shape } },
    errors: { shape: { kind: 'array', item: SkillCatalogErrorSerde.shape } },
  },
});
export const SetSkillEnabledRequestSerde = defineSerde<SetSkillEnabledRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    sourceId: { shape: string },
    revision: { shape: string },
    enabled: { shape: { kind: 'bool' } },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'Unavailable' | 'InvalidCatalog') {
    super(kind);
    this.name = 'SkillCatalogCommandError';
  }
  toJSON() {
    return this.kind === 'Unavailable' ? 'unavailable' : 'invalidCatalog';
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('skill catalog error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});
export const agentListApplicationSkills = (store: AppStore): Promise<SkillCatalogResponse> => commandWorker(() => listFromRoot(store.agentConfigurationDirectory()), () => new Error('Unavailable'));
export const agentSetApplicationSkillEnabled = (store: AppStore, request: SetSkillEnabledRequest): Promise<SkillCatalogResponse> => commandWorker(() => setFromRoot(store.agentConfigurationDirectory(), request), () => new Error('Unavailable'));

export async function setFromRoot(root: string, request: SetSkillEnabledRequest): Promise<SkillCatalogResponse> {
  const current = await listFromRoot(root);
  if (!current.skills.some(skill => skill.sourceId === request.sourceId && skill.revision === request.revision)) {
    throw new Error('InvalidCatalog');
  }
  try {
    await rules.setEnabled(root, request.sourceId, request.enabled);
  } catch (cause) {
    throw mapConfigError(cause);
  }
  return listFromRoot(root);
}

export async function listFromRoot(root: string): Promise<SkillCatalogResponse> {
  let discovered, configured;
  try {
    discovered = await discover(root);
  } catch (cause) {
    throw mapRootError(cause);
  }
  try {
    configured = await rules.read(root);
  } catch (cause) {
    throw mapConfigError(cause);
  }
  return {
    schemaVersion: 1,
    environmentId: 'application',
    skills: discovered.skills.map(skill => ({
      sourceId: skill.identity.source_id,
      name: skill.name,
      description: skill.description,
      revision: skill.identity.revision,
      allowImplicitInvocation: skill.allow_implicit_invocation,
      enabled: configured.enabled(skill.identity.source_id),
    })),
    errors: discovered.rejected.map(([sourceId, error]) => ({ sourceId, code: errorCode(error) })),
  };
}

function mapConfigError(error: unknown): Error {
  if (!(error instanceof ConfigReadError))
    throw error;
  return error.kind === 'Read' ? mapRootError(error.original!) : new Error('InvalidCatalog');
}

function mapRootError(error: unknown): Error {
  if (!(error instanceof InstructionReadError))
    throw error;
  return new Error(error.kind === 'Unavailable' || error.kind === 'UnsupportedPlatform' ? 'Unavailable' : 'InvalidCatalog');
}

function errorCode(error: SkillReadError): string {
  switch (error.kind) {
    case 'NotFound': return 'not_found';
    case 'Parse': return 'invalid_document';
    case 'Selection': return 'invalid_selection';
    case 'Read': switch ((error.original as InstructionReadError).kind) {
      case 'Budget': return 'budget_exceeded';
      case 'Encoding': return 'invalid_encoding';
      case 'Unavailable': return 'unavailable';
      case 'UnsupportedPlatform': return 'unsupported_platform';
      case 'InvalidScope':
      case 'Unauthorized': return 'unauthorized';
    }
  }
}
