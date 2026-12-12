// Original repository/compaction_hook_trust.rs, c54f796. Codex e363b08c hook discovery, Apache-2.0 / Copyright 2025 OpenAI.
import path from 'node:path';
import type { InstructionRootIdentity } from '../instructions.mts';
import type { AgentHost } from '../model.mts';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { hasControl, isNilUuid, ownedValueEqual, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';

const MAX_REVISION = 9007199254740991n;

export class TrustError extends Error {
  constructor(readonly code: 'Storage' | 'Conflict' | 'Invalid') {
    super({
      Storage: 'hook trust unavailable',
      Conflict: 'hook trust changed',
      Invalid: 'invalid hook trust scope',
    }[code]);
  }
}

export class GrantKey {
  private constructor(readonly root: string, readonly handler: string, readonly host: string, readonly model: ModelIdentity) { }
  static new(root: string, handler: string, host: AgentHost, model: ModelIdentity): GrantKey {
    const valid = (value: string) => value !== '' && utf8Length(value) <= 256n && rustTrim(value) === value && !hasControl(value);
    if (!path.isAbsolute(root) || utf8Length(root) > 4096n || root.includes('\0') || isNilUuid(handler) || !valid(model.providerId) || !valid(model.modelId) || model.revision !== null && !valid(model.revision) || host === 'General') {
      throw new TrustError('Invalid');
    }
    const keyHost = host === 'Writing' ? 'writing' : host === 'Reading' ? 'reading' : host === 'Review' ? 'review' : host === 'Notes' ? 'notes' : (() => {
      throw new TrustError('Invalid');
    })();
    return new GrantKey(root, handler, keyHost, structuredClone(model));
  }
}

export class GrantState {
  constructor(readonly key: GrantKey, public revision: bigint, public granted: boolean, readonly device: bigint, readonly inode: bigint, readonly configuration_revision: string) { }
  allows(key: GrantKey, root: InstructionRootIdentity, configurationRevision: string): boolean {
    return this.granted && ownedValueEqual(this.key, key) && key.root === root.canonicalPath && this.device === root.device && this.inode === root.inode && this.configuration_revision === configurationRevision;
  }
}
const binding = (key: GrantKey) => [
  key.root,
  key.handler,
  key.host,
  key.model.providerId,
  key.model.modelId,
  key.model.revision ?? '',
];

export async function read(db: Connection, key: GrantKey): Promise<GrantState | null> {
  try {
    const row = await db.get('select revision,granted,source_device,source_inode,configuration_revision from agent_compaction_hook_trust where source_root=?1 and handler_id=?2 and host=?3 and provider_id=?4 and model_id=?5 and model_revision=?6', binding(key));
    if (row === undefined)
      return null;
    const device = BigInt(String(row.source_device));
    const inode = BigInt(String(row.source_inode));
    if (device < 0n || inode < 0n || device > 0xffffffffffffffffn || inode > 0xffffffffffffffffn) {
      throw new Error();
    }
    return new GrantState(key, BigInt(row.revision as bigint), Boolean(row.granted), device, inode, String(row.configuration_revision));
  } catch {
    throw new TrustError('Storage');
  }
}

async function immediate<T>(db: Connection, body: () => Promise<T>): Promise<T> {
  try {
    await db.exec('BEGIN IMMEDIATE');
  } catch {
    throw new TrustError('Storage');
  }
  try {
    const value = await body();
    try {
      await db.exec('COMMIT');
    } catch {
      throw new TrustError('Storage');
    }
    return value;
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}

export async function update(db: Connection, key: GrantKey, expectedRevision: bigint, root: InstructionRootIdentity, configurationRevision: string, granted: boolean): Promise<GrantState> {
  if (key.root !== root.canonicalPath || !/^[0-9a-f]{64}$/u.test(configurationRevision) || expectedRevision >= MAX_REVISION) {
    throw new TrustError('Invalid');
  }
  return immediate(db, async () => {
    if (((await read(db, key))?.revision ?? 0n) !== expectedRevision) {
      throw new TrustError('Conflict');
    }
    const revision = expectedRevision + 1n;
    try {
      await db.run("insert into agent_compaction_hook_trust(source_root,handler_id,host,provider_id,model_id,model_revision,source_device,source_inode,configuration_revision,revision,granted) values (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) on conflict(source_root,handler_id,host,provider_id,model_id,model_revision) do update set source_device=excluded.source_device,source_inode=excluded.source_inode,configuration_revision=excluded.configuration_revision,revision=excluded.revision,granted=excluded.granted,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')", [
        ...binding(key),
        root.device.toString(),
        root.inode.toString(),
        configurationRevision,
        revision,
        granted ? 1 : 0,
      ]);
    } catch {
      throw new TrustError('Storage');
    }
    return new GrantState(key, revision, granted, root.device, root.inode, configurationRevision);
  });
}

export async function revoke(db: Connection, key: GrantKey, expectedRevision: bigint): Promise<GrantState> {
  if (expectedRevision === 0n || expectedRevision >= MAX_REVISION) {
    throw new TrustError('Invalid');
  }
  return immediate(db, async () => {
    const state = await read(db, key);
    if (state === null || state.revision !== expectedRevision) {
      throw new TrustError('Conflict');
    }
    state.revision += 1n;
    state.granted = false;
    try {
      await db.run("update agent_compaction_hook_trust set granted=0,revision=?7,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where source_root=?1 and handler_id=?2 and host=?3 and provider_id=?4 and model_id=?5 and model_revision=?6", [...binding(key), state.revision]);
    } catch {
      throw new TrustError('Storage');
    }
    return state;
  });
}
// Same Core bindings used by the original in-module regression tests.
export { MAX_REVISION };
