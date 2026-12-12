// Original versioned registration, preserving historical version-one ownership.
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../storage/index.mts';
import { TextTools, READ, PATCH } from './index.mts';
import type { FileWorkspaceHandle } from './file-workspace.mts';
import { TEXT_SQL } from './original-sql.mts';

export function registration(store: AppStore, record: SubmissionRecord, previous: OwnedToolRegistration) {
  return registrationInner(store, record, previous, null);
}

export function registrationWithWorkspace(store: AppStore, record: SubmissionRecord, previous: OwnedToolRegistration, workspace: FileWorkspaceHandle) {
  return registrationInner(store, record, previous, workspace);
}

async function registrationInner(store: AppStore, record: SubmissionRecord, previous: OwnedToolRegistration, fileWorkspace: FileWorkspaceHandle) {
  const sql = TEXT_SQL['registration.rs:registration_inner'];
  let migrated: boolean | null = null;
  try {
    const db = await store.connection();
    try {
      const row = await db.raw.get(sql[0]);
      if (row)
        migrated = Boolean(Object.values(row)[0]);
    } finally {
      await db.close();
    }
  } catch { }
  if (migrated === false)
    return previous;
  let version: bigint | null = null;
  try {
    const db = await store.connection();
    try {
      const row = await db.raw.get(sql[1]);
      if (!row)
        throw new Error('missing contract presence');
      if (!Boolean(Object.values(row)[0])) {
        version = 1n;
      } else {
        await db.raw.run(sql[2], [record.conversation_id, record.request_id]);
        const row = await db.raw.get(sql[3], [record.conversation_id, record.request_id]);
        if (row)
          version = BigInt(Object.values(row)[0] as bigint);
      }
    } finally {
      await db.close();
    }
  } catch { }
  const [old, executor] = previous.intoParts();
  const names = new Set(old.filter(definition => definition.namespace === null).map(definition => definition.name));
  const qualifiedNames = new Map<string, Set<string>>();
  for (const definition of old) {
    if (definition.namespace !== null) {
      let names = qualifiedNames.get(definition.namespace);
      if (!names)
        qualifiedNames.set(definition.namespace, names = new Set());
      names.add(definition.name);
    }
  }
  const tools = new TextTools(store, record, executor, names, qualifiedNames, fileWorkspace);
  let definitions = old;
  if (version !== 1n) {
    definitions = old.filter(definition => definition.namespace !== null || ![PATCH, READ, 'research_propose_note_rewrite'].includes(definition.name));
    if (version === 2n)
      definitions = [...definitions, ...await tools.definitions()];
  }
  return new OwnedToolRegistration(definitions, tools);
}
