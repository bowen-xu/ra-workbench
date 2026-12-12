// Original repository/hook_spills.rs, c54f796: immutable receipts become grants only through completed context.
import { createHash } from 'node:crypto';
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import type { compaction_hooks } from '@research-assistant/agent-core/context';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { FileVersion } from '@research-assistant/agent-core/workspace';
import { isNilUuid, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import * as windows from './context-windows.mts';
import { ContextWindowError as E } from './context-windows.mts';

type Request = compaction_hooks.CompactionHookRequest;

function model(request: Request): string {
  if (request.stage !== 'sessionStartCompact' || [request.conversation_id, request.operation_id, request.turn_id].some(isNilUuid) || rustTrim(request.model.providerId) === '' || rustTrim(request.model.modelId) === '') {
    throw new E('Invalid');
  }
  let encoded;
  try {
    encoded = new TextDecoder().decode(ModelIdentitySerde.encode(request.model));
  } catch {
    throw new E('Invalid');
  }
  if (utf8Length(encoded) > 16384n)
    throw new E('Invalid');
  return encoded;
}

async function storage<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}

async function current(db: Connection, request: Request): Promise<void> {
  const history = await windows.readProjection(db, request.conversation_id);
  await storage(async () => {
    const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [request.conversation_id]);
    if (row === undefined)
      throw new Error();
    if (row.archived || history.activeTurn() !== request.turn_id || BigInt(row.durable_count as bigint) !== history.seq()) {
      throw new E('Inactive');
    }
    const active = await windows.readActive(db, request.conversation_id);
    if (active === null || !await windows.isAncestor(db, request.conversation_id, active.window_id, request.operation_id)) {
      throw new E('Conflict');
    }
  });
}

export function locator(id: string): string {
  return `hook-artifact://${id}`;
}

export async function invocationCutoff(db: Connection, conversation: string, turn: string): Promise<bigint> {
  const history = await windows.readProjection(db, conversation);
  return storage(async () => {
    const row = await db.get('select durable_count,archived from agent_conversations where id=?1', [conversation]);
    if (row === undefined)
      throw new Error();
    if (row.archived || BigInt(row.durable_count as bigint) !== history.seq() || history.activeTurn() !== turn) {
      throw new E('Inactive');
    }
    return history.seq();
  });
}

export async function validateRequest(db: Connection, request: Request): Promise<void> {
  model(request);
  await current(db, request);
}
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

export async function saveReceipt(db: Connection, request: Request, id: string, version: FileVersion): Promise<void> {
  const identity = model(request);
  await current(db, request);
  if (isNilUuid(id) || version.executable || version.byte_size > 32n * 1024n * 1024n || !/^[0-9a-f]{64}$/u.test(version.sha256)) {
    throw new E('Invalid');
  }
  await storage(async () => {
    const row = await db.get('select byte_size from content_objects where sha256=?1', [version.sha256]);
    if (row === undefined)
      throw new Error();
    if (BigInt(row.byte_size as bigint) !== version.byte_size) {
      throw new E('Conflict');
    }
    await db.run('insert into agent_hook_spill_artifacts(id,source_conversation_id,source_window_id,turn_id,phase,model_json,content_sha256) values(?1,?2,?3,?4,?5,?6,?7)', [
      id,
      request.conversation_id,
      request.operation_id,
      request.turn_id,
      request.phase,
      identity,
      version.sha256,
    ]);
  });
}

export async function bindPreview(db: Connection, request: Request, id: string, preview: string): Promise<void> {
  const identity = model(request);
  await current(db, request);
  if (utf8Length(preview) > 1024n * 1024n || !preview.endsWith(`\n\nFull hook output saved to: ${locator(id)}`)) {
    throw new E('Invalid');
  }
  await storage(async () => {
    const exists = await db.get('select exists(select 1 from agent_hook_spill_artifacts where id=?1 and source_conversation_id=?2 and source_window_id=?3 and turn_id=?4 and phase=?5 and model_json=?6) as present', [
      id,
      request.conversation_id,
      request.operation_id,
      request.turn_id,
      request.phase,
      identity,
    ]);
    if (!exists?.present)
      throw new E('Conflict');
    const hash = digest(preview);
    await db.run('insert into agent_hook_spill_previews(artifact_id,preview_sha256) values(?1,?2) on conflict(artifact_id) do nothing', [id, hash]);
    if ((await db.get('select preview_sha256 from agent_hook_spill_previews where artifact_id=?1', [id]))?.preview_sha256 !== hash) {
      throw new E('Conflict');
    }
  });
}

async function supported(db: Connection): Promise<boolean> {
  return storage(async () => Boolean((await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_hook_spill_artifacts') as present"))?.present));
}

export async function activate(db: Connection, request: Request, audit: bigint, boundary: bigint, contexts: readonly string[]): Promise<void> {
  if (!await supported(db))
    return;
  const identity = model(request);
  const active = await windows.readActive(db, request.conversation_id);
  if (active === null || !await windows.isAncestor(db, request.conversation_id, active.window_id, request.operation_id)) {
    throw new E('Conflict');
  }
  for (const text of contexts) {
    await storage(() => db.run('insert into agent_hook_spill_grants(conversation_id,window_id,source_audit_seq,artifact_id,turn_id,boundary_seq) select ?1,?9,?3,a.id,?4,?5 from agent_hook_spill_artifacts a join agent_hook_spill_previews p on p.artifact_id=a.id where a.source_conversation_id=?1 and a.source_window_id=?2 and a.turn_id=?4 and a.model_json=?6 and a.phase=?7 and p.preview_sha256=?8 on conflict(conversation_id,window_id,source_audit_seq,artifact_id) do nothing', [
      request.conversation_id,
      request.operation_id,
      audit,
      request.turn_id,
      boundary,
      identity,
      request.phase,
      digest(text),
      active.window_id,
    ]));
  }
}

export async function inherit(db: Connection, parent: string, child: string, window: readonly [string, string], context: readonly [bigint, string, bigint]): Promise<void> {
  if (!await supported(db))
    return;
  const [source, target] = window, [audit, turn, boundary] = context;
  await storage(() => db.run('insert into agent_hook_spill_grants(conversation_id,window_id,source_audit_seq,artifact_id,turn_id,boundary_seq) select ?1,?2,source_audit_seq,artifact_id,turn_id,boundary_seq from agent_hook_spill_grants where conversation_id=?3 and window_id=?4 and source_audit_seq=?5 and turn_id=?6 and boundary_seq=?7', [child, target, parent, source, audit, turn, boundary]));
}

export async function resolve(db: Connection, conversation: string, id: string, identity: ModelIdentity, through: bigint): Promise<readonly [FileVersion, string]> {
  const history = await windows.readProjection(db, conversation);
  if (through > history.seq())
    throw new E('Conflict');
  return storage(async () => {
    const row = await db.get('select archived from agent_conversations where id=?1', [conversation]);
    if (row === undefined)
      throw new Error();
    if (row.archived)
      throw new E('Inactive');
    let encoded;
    try {
      encoded = new TextDecoder().decode(ModelIdentitySerde.encode(identity));
    } catch {
      throw new E('Invalid');
    }
    const rows = await db.all('select g.turn_id,c.sha256,c.byte_size,c.relative_path from agent_hook_spill_grants g join agent_hook_spill_artifacts a on a.id=g.artifact_id join content_objects c on c.sha256=a.content_sha256 where g.conversation_id=?1 and g.artifact_id=?2 and a.model_json=?3 and g.boundary_seq<=?4 order by g.boundary_seq desc', [conversation, id, encoded, through]);
    for (const value of rows) {
      let turn;
      try {
        turn = stringifyUuid(parseUuid(String(value.turn_id)));
      } catch {
        throw new E('Invalid');
      }
      if (history.turn(turn) !== undefined) {
        return [
          {
            sha256: String(value.sha256),
            byte_size: BigInt(value.byte_size as bigint),
            executable: false,
          },
          String(value.relative_path),
        ];
      }
    }
    throw new E('Inactive');
  });
}
