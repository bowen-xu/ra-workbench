// Original agent/skill_document_commands.rs, c54f796. Resolves exact registered identities; never renderer filesystem paths.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { defineSerde, readShape } from '@research-assistant/workbench-backend-sdk/serde';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { SkillIdentity } from '@research-assistant/agent-core/skills';
import type { AppStore } from '../storage/index.mts';
import type { NativeHostError } from '../runtime-plugins/native/diagnostics.mts';
import * as catalog from './resource-catalog.mts';
import { InstructionReadError, type InstructionRootIdentity } from './instructions.mts';
import { discover } from './skills/application.mts';
import { readDescriptor, loadSelected } from './skills/files.mts';
import { isTrusted, confirmed as confirmedTrust } from './repository/instruction-trust.mts';
import { commandWorker } from './resource-command-worker.mts';

export class Error extends globalThis.Error {
  constructor(readonly kind: 'Unavailable' | 'InvalidSelection' | 'Native', readonly original: NativeHostError | null = null) {
    super(kind);
    this.name = 'SkillDocumentCommandError';
  }
  toJSON() {
    return this.kind === 'Native' ? this.original!.toJSON() : this.kind === 'Unavailable' ? 'unavailable' : 'invalidSelection';
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('skill document error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});
export const agentReadSkillDocument = (store: AppStore, identity: SkillIdentity, scope: catalog.Request | null): Promise<string> => readCurrent(store, identity, scope);

function catalogFailure(error: unknown): Error {
  if (!(error instanceof catalog.Error))
    throw error;
  return error.kind === 'Native' ? new Error('Native', error.original) : new Error('InvalidSelection');
}

export async function readCurrent(store: AppStore, identity: SkillIdentity, scope: catalog.Request | null): Promise<string> {
  return commandWorker(() => read(store, identity, scope), () => new Error('Unavailable'));
}

export async function read(store: AppStore, identity: SkillIdentity, scope: catalog.Request | null): Promise<string> {
  return readUsing(store, identity, scope, async (request) => {
    try {
      return await catalog.list(store, request);
    } catch {
      throw new Error('InvalidSelection');
    }
  });
}

async function readUsing(store: AppStore, identity: SkillIdentity, scope: catalog.Request | null, getCatalog: (request: catalog.Request) => Promise<catalog.Resource[]>): Promise<string> {
  let root: string;
  let resource: string | null;
  if (identity.environment_id === 'application') {
    let found;
    try {
      found = await discover(store.agentConfigurationDirectory());
    } catch {
      throw new Error('InvalidSelection');
    }
    if (!found.skills.some(skill => ownedValueEqual(skill.identity, identity))) {
      throw new Error('InvalidSelection');
    }
    root = store.agentConfigurationDirectory();
    resource = null;
  } else {
    if (scope === null || scope.kind === 'note' || scope.kind === 'readingNote') {
      throw new Error('InvalidSelection');
    }
    const resources = await getCatalog(scope);
    if (!resources.some(resource => resource.input.type === 'skill' && ownedValueEqual(resource.input.identity, identity))) {
      throw new Error('InvalidSelection');
    }
    try {
      resource = readShape({ kind: 'uuid' }, scope.resourceId) as string;
    } catch {
      throw new Error('InvalidSelection');
    }
    root = join(store.workspaceResourceDirectory(), resource, 'source');
  }
  try {
    root = await realpath(root);
  } catch {
    throw new Error('Unavailable');
  }
  const authorize = async (opened: InstructionRootIdentity): Promise<void> => {
    if (resource !== null) {
      let scope;
      try {
        scope = await confirmedTrust(store, resource);
      } catch {
        throw new InstructionReadError('Unavailable');
      }
      let guard;
      try {
        guard = await store.connection();
      } catch {
        throw new InstructionReadError('Unavailable');
      }
      try {
        let trusted: boolean;
        try {
          trusted = await isTrusted(guard.raw, resource, opened, scope);
        } catch {
          throw new InstructionReadError('Unavailable');
        }
        if (!trusted)
          throw new InstructionReadError('Unauthorized');
      } finally {
        await guard.close();
      }
    } else if (opened.canonicalPath !== root) {
      throw new InstructionReadError('Unauthorized');
    }
  };
  let descriptor;
  try {
    descriptor = await readDescriptor(root, identity.source_id, identity.environment_id, authorize);
  } catch {
    throw new Error('InvalidSelection');
  }
  if (!ownedValueEqual(descriptor.identity, identity)) {
    throw new Error('InvalidSelection');
  }
  let loaded;
  try {
    loaded = await loadSelected(root, descriptor, true, 1048576n, authorize);
  } catch {
    throw new Error('InvalidSelection');
  }
  return loaded.body;
}
