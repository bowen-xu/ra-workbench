// Original context_fragments/fork.rs, c54f796; Codex e363b08c rollout reconstruction, Apache-2.0 / Copyright 2025 OpenAI.
import { v7 as nowV7, parse as parseUuid, stringify as stringifyUuid, version as uuidVersion } from '../../../runtime/uuid.mts';
import { CatalogError } from '@research-assistant/agent-core/conversation';
import { isNilUuid, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import * as windows from '../context-windows.mts';
import { read, anchorValid, fragmentSerde } from '../context-fragments.mts';

const map = (cause: unknown): CatalogError => new CatalogError(cause instanceof windows.ContextWindowError && cause.code === 'Storage' ? 'Unavailable' : 'Corrupt');

export async function inheritForFork(db: Connection, parent: string, child: string, end: bigint, windowsMap: ReadonlyMap<string, string>): Promise<void> {
  const mapping = new Map(windowsMap);
  try {
    if (!(await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_context_fragments') as present"))?.present) {
      return;
    }
    const row = await db.get('select window_id from agent_initial_context_windows where conversation_id=?1', [parent]);
    const childRoot = nowV7();
    await db.run('insert into agent_initial_context_windows(conversation_id,window_id) values(?1,?2)', [child, childRoot]);
    if (row !== undefined) {
      let root;
      try {
        root = stringifyUuid(parseUuid(String(row.window_id)));
      } catch {
        throw new CatalogError('Corrupt');
      }
      if (isNilUuid(root) || uuidVersion(root) !== 7 || mapping.has(root)) {
        throw new CatalogError('Corrupt');
      }
      mapping.set(root, childRoot);
      try {
        await windows.initialMetadata.inheritForFork(db, parent, root, child, childRoot, end);
      } catch (cause) {
        throw map(cause);
      }
    }
    let history;
    try {
      history = await windows.readProjection(db, child);
    } catch (cause) {
      throw map(cause);
    }
    let bytes = 0n;
    for (const [source, target] of mapping) {
      let batches;
      try {
        batches = await read(db, parent, source, 0n);
      } catch (cause) {
        throw map(cause);
      }
      for (const original of batches) {
        if (original.boundary_seq > end || history.turn(original.turn_id) === undefined) {
          continue;
        }
        const batch = {
          ...original,
          conversation_id: child,
          window_id: target,
        };
        if (!anchorValid(history, batch))
          throw new CatalogError('Corrupt');
        let encoded;
        try {
          encoded = new TextDecoder().decode(fragmentSerde.encode(batch.fragments));
        } catch {
          throw new CatalogError('Corrupt');
        }
        bytes += utf8Length(encoded);
        if (bytes > BigInt(windows.MAX_CHECKPOINT_BYTES)) {
          throw new CatalogError('TooLarge');
        }
        await db.run('insert into agent_context_fragments(conversation_id,window_id,boundary_seq,turn_id,anchor_item_id,fragments_json) values(?1,?2,?3,?4,?5,?6)', [child, target, batch.boundary_seq, batch.turn_id, batch.anchor_item_id, encoded]);
      }
    }
  } catch (cause) {
    throw cause instanceof CatalogError ? cause : new CatalogError('Unavailable');
  }
}
