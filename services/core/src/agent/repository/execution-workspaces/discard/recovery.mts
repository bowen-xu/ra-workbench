// Original execution_workspaces/discard/recovery.rs, c54f796: read-only intent discovery grants no deletion authority.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../../runtime/uuid.mts';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../../storage/connection.mts';
import { WorkspaceError as E, type ConfirmedWorkspace } from '../../execution-workspaces.mts';
import { Request, read, type State } from '../discard.mts';

export function decode(row: Readonly<Record<string, unknown>>): readonly [Request, string] {
  const id = (key: string) => {
    try {
      return stringifyUuid(parseUuid(String(row[key])));
    } catch {
      throw new Error('InvalidQuery');
    }
  };
  return [
    new Request(id('operation_id'), {
      conversation_id: id('conversation_id'),
      request_id: id('request_id'),
      turn_id: id('turn_id'),
      context_snapshot_id: id('context_snapshot_id'),
      resource_id: id('resource_id'),
      lease_id: id('lease_id'),
      manifest_hash: String(row.manifest_hash),
    }, String(row.environment_id), String(row.inventory_hash)),
    String(row.state),
  ];
}

export async function find(db: Connection, conversation: string, submission: string, workspaceResource: string, context: string, scope: ConfirmedWorkspace): Promise<readonly [Request, State] | null> {
  if ([conversation, submission, workspaceResource, context].some(isNilUuid)) {
    throw new E('Conflict');
  }
  if (scope.resource !== workspaceResource)
    throw new E('Denied');
  try {
    const visible = (await db.get("select exists(select 1 from agent_submissions s join agent_conversations c on c.id=s.conversation_id join agent_conversation_bindings b on b.conversation_id=c.id where s.conversation_id=?1 and s.request_id=?2 and s.context_snapshot_id=?3 and b.resource_kind not in ('note','readingNote') and b.resource_id=?4) as present", [conversation, submission, context, workspaceResource]))?.present;
    if (!visible)
      throw new E('Denied');
    const row = await db.get('select operation_id,conversation_id,request_id,turn_id,context_snapshot_id,resource_id,lease_id,environment_id,manifest_hash,inventory_hash,state from agent_workspace_discards where conversation_id=?1 and request_id=?2', [conversation, submission]);
    if (row === undefined)
      return null;
    const [request] = decode(row);
    request.validate();
    if (request.binding.resource_id !== workspaceResource || request.binding.context_snapshot_id !== context) {
      throw new E('Conflict');
    }
    const turn = await db.get('select turn_id from agent_submissions where conversation_id=?1 and request_id=?2', [conversation, submission]);
    if (turn === undefined)
      throw new Error('QueryReturnedNoRows');
    if (turn.turn_id !== request.binding.turn_id)
      throw new E('Conflict');
    const state = await read(db, request);
    if (state === null)
      throw new E('Conflict');
    return [request, state];
  } catch (cause) {
    throw cause instanceof E ? cause : new E('Storage');
  }
}
