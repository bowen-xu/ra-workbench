// Original registered read-only package snapshots outside the writable execution tree.
import { createHash } from 'node:crypto';
import { stat, lstat, mkdir, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { RunError } from '@research-assistant/agent-core/runner';
import type { SkillIdentity } from '@research-assistant/agent-core/skills';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../storage/index.mts';
import { InstructionReadError } from '../instructions.mts';
import { workspaceEnvironmentResourceId } from '../workspace-scope.mts';
import { isTrusted, confirmed as confirmedTrust } from '../repository/instruction-trust.mts';
import { loadSelected } from './files.mts';
import { copyPackageWithBudget } from './import.mts';

export function relative(identity: SkillIdentity) {
  return `../skills/${createHash('sha256').update(`${identity.environment_id}/${identity.source_id}/${identity.revision}`).digest('hex')}`;
}
const uuid = defineSerde<string>({ kind: 'uuid' });

export async function freeze(store: AppStore, record: SubmissionRecord, work: string) {
  const base = join(dirname(work), 'skills');
  try {
    let exists = false;
    try {
      await stat(base);
      exists = true;
    } catch { }
    if (exists) {
      if ((await lstat(base)).isSymbolicLink())
        throw new RunError('ToolRejected');
    } else {
      await mkdir(base);
    }
    const remaining = { value: 128n * 1024n * 1024n };
    for (const skill of record.input.skills) {
      const identity = skill.descriptor.identity;
      let root: string;
      const resourceEnvId = identity.environment_id === 'application' ? null : workspaceEnvironmentResourceId(identity.environment_id);
      if (identity.environment_id === 'application') {
        root = store.agentConfigurationDirectory();
      } else if (resourceEnvId !== null) {
        root = join(store.workspaceResourceDirectory(), uuid.decode(encodeJsonValue(resourceEnvId)), 'source');
      } else {
        throw new RunError('ToolRejected');
      }
      root = await realpath(root);
      await loadSelected(root, skill.descriptor, true, 1024n * 1024n, async (opened) => {
        if (identity.environment_id === 'application' && opened.canonicalPath === root)
          return;
        let id: string;
        try {
          id = uuid.decode(encodeJsonValue(resourceEnvId ?? ''));
        } catch {
          throw new InstructionReadError('Unauthorized');
        }
        let db;
        const scope = await confirmedTrust(store, id).catch(() => {
          throw new InstructionReadError('Unavailable');
        });
        try {
          db = await store.connection();
          if (!await isTrusted(db.raw, id, opened, scope)) {
            throw new InstructionReadError('Unauthorized');
          }
        } catch (cause) {
          if (cause instanceof InstructionReadError)
            throw cause;
          throw new InstructionReadError('Unavailable');
        } finally {
          db?.close();
        }
      });
      const destination = join(work, relative(identity));
      try {
        await stat(destination);
        throw new RunError('ToolRejected');
      } catch (cause) {
        if (cause instanceof RunError)
          throw cause;
      }
      await copyPackageWithBudget(dirname(join(root, identity.source_id)), destination, remaining);
    }
    return [base];
  } catch {
    throw new RunError('ToolRejected');
  }
}
