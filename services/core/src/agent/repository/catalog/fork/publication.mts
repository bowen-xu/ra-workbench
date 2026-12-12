// Original catalog/fork/publication.rs, c54f796: entire historical child is published by the facade-owned transaction.
import { CatalogError, materializeForkHistory, type ConversationForkRequest, type ConversationSummary } from '@research-assistant/agent-core/conversation';
import { encodeAgentEvent, type AgentEvent } from '@research-assistant/agent-core/protocol';
import type { Connection } from '../../../../storage/connection.mts';
import { SqlMutationError } from '../../../../data-interface/sql-immediate/types.mts';
import { bindingKind, bindingTargetSql } from '../../catalog.mts';
import { replay, validateForkRequest } from '../fork.mts';
import * as search from '../../search-visibility.mts';
import * as windows from '../../context-windows.mts';

export class PreparedFork {
  private constructor(readonly requestValue: ConversationForkRequest, readonly summary: ConversationSummary, readonly end: bigint, readonly encoded: readonly string[], readonly turns: readonly (readonly [string, string])[]) { }
  request(): ConversationForkRequest {
    return this.requestValue;
  }
  static prepare(request: ConversationForkRequest, summary: ConversationSummary, events: readonly AgentEvent[]): PreparedFork {
    validateForkRequest(request);
    if (summary.id !== request.parent_id || summary.durable_count !== BigInt(events.length)) {
      throw new CatalogError('Corrupt');
    }
    const history = materializeForkHistory(request, events);
    const turns: (readonly [string, string])[] = [];
    for (const event of history) {
      const p = event.payload();
      if (p.type === 'turnStarted')
        turns.push([p.turnId, p.contextSnapshotId]);
    }
    let encoded;
    try {
      encoded = history.map(event => new TextDecoder().decode(encodeAgentEvent(event)));
    } catch {
      throw new CatalogError('Corrupt');
    }
    return new PreparedFork(request, summary, BigInt(history.length), encoded, turns);
  }
}

export async function forkIn(db: Connection, prepared: PreparedFork, targetConfirmed = false): Promise<void> {
  const request = prepared.request();
  try {
    if (await replay(db, request) !== null)
      throw new CatalogError('Conflict');
    const parent = request.parent_id;
    const child = request.child_id;
    const bound = (await db.get('select exists(select 1 from agent_conversation_bindings where conversation_id=?1 and resource_kind=?2 and resource_id=?3) as present', [parent, bindingKind(request.binding.kind), request.binding.resourceId]))?.present;
    const target = bindingTargetSql(request.binding.kind, targetConfirmed);
    if (!bound || !(target === undefined ? targetConfirmed : target === null ? true : Boolean((await db.get(target, [request.binding.resourceId]))?.present))) {
      throw new CatalogError('NotFound');
    }
    const row = await db.get('select durable_count from agent_conversations where id=?1', [parent]);
    if (row === undefined)
      throw new CatalogError('NotFound');
    if (BigInt(row.durable_count as bigint) !== prepared.summary.durable_count) {
      throw new CatalogError('Conflict');
    }
    const title = [...prepared.summary.title].slice(0, 175).join('') + ' · 分支';
    await db.run('insert into agent_conversations(id,title,durable_count) values(?1,?2,?3)', [child, title, prepared.end]);
    await db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [child, bindingKind(request.binding.kind), request.binding.resourceId]);
    for (const [ordinal, json] of prepared.encoded.entries()) {
      await db.run('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)', [child, ordinal, json]);
    }
    await search.rebuildIn(db, child);
    for (const [turn, snapshot] of prepared.turns) {
      await db.run('insert into agent_fork_turn_sources(conversation_id,turn_id,source_conversation_id,context_snapshot_id) values(?1,?2,coalesce((select source_conversation_id from agent_fork_turn_sources where conversation_id=?3 and turn_id=?2),?3),?4)', [child, turn, parent, snapshot]);
    }
    await windows.inheritForFork(db, parent, child, prepared.end);
    await db.run('insert into agent_conversation_forks(child_id,parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id) values(?1,?2,?3,?4,?5,?6)', [
      child,
      parent,
      request.through_turn_id,
      prepared.end,
      bindingKind(request.binding.kind),
      request.binding.resourceId,
    ]);
  } catch (cause) {
    throw cause instanceof SqlMutationError ? cause : new SqlMutationError(cause instanceof CatalogError ? 'Domain' : 'Sql', cause);
  }
}
