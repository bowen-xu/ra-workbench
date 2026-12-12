// Original compaction_hook_audit/context/fork.rs, c54f796; Codex e363b08c rollout reconstruction, Apache-2.0 / Copyright 2025 OpenAI.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../../runtime/uuid.mts';
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../../storage/connection.mts';
import { validate, contextsSerde } from '../context.mts';
import * as windows from '../../context-windows.mts';
import * as hookSpills from '../../hook-spills.mts';

export async function inherit(db: Connection, parent: string, child: string, end: bigint, windowsMap: ReadonlyMap<string, string>): Promise<void> {
  try {
    if (!(await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_inherited_hook_contexts') as present"))?.present) {
      return;
    }
    let history;
    try {
      history = await windows.readProjection(db, child);
    } catch {
      throw new CatalogError('Corrupt');
    }
    let bytes = 0n;
    for (const [source, target] of windowsMap) {
      const rows = await db.all('select audit_seq,conversation_id,turn_id,boundary_seq,contexts_json from agent_compact_hook_contexts where conversation_id=?1 and window_id=?2 and boundary_seq<=?3 union all select source_audit_seq,source_conversation_id,turn_id,boundary_seq,contexts_json from agent_inherited_hook_contexts where conversation_id=?1 and window_id=?2 and boundary_seq<=?3 order by boundary_seq,audit_seq', [parent, source, end]);
      for (const row of rows) {
        let audit: bigint;
        let origin: string;
        let turn: string;
        let boundary: bigint;
        let encoded: string;
        try {
          audit = BigInt(row.audit_seq as bigint);
          origin = String(row.conversation_id);
          turn = stringifyUuid(parseUuid(String(row.turn_id)));
          boundary = BigInt(row.boundary_seq as bigint);
          if (typeof row.contexts_json !== 'string')
            throw new Error();
          encoded = row.contexts_json;
        } catch {
          throw new CatalogError('Corrupt');
        }
        if (history.turn(turn) === undefined)
          continue;
        bytes += utf8Length(encoded);
        if (bytes > BigInt(windows.MAX_CHECKPOINT_BYTES)) {
          throw new CatalogError('TooLarge');
        }
        try {
          validate({
            outcome: 'continue',
            additional_contexts: contextsSerde.decode(Buffer.from(encoded)),
          });
        } catch {
          throw new CatalogError('Corrupt');
        }
        await db.run('insert into agent_inherited_hook_contexts(conversation_id,window_id,source_audit_seq,source_conversation_id,turn_id,boundary_seq,contexts_json) values(?1,?2,?3,?4,?5,?6,?7)', [child, target, audit, origin, turn, boundary, encoded]);
        try {
          await hookSpills.inherit(db, parent, child, [source, target], [audit, turn, boundary]);
        } catch {
          throw new CatalogError('Unavailable');
        }
      }
    }
  } catch (cause) {
    throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
  }
}
