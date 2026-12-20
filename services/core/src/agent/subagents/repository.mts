import type { SubtaskSpec } from '@research-assistant/agent-core/subtasks';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import * as subtasks from '../repository/subtasks.mts';
import {
  defaultContextRestrictionForRole,
  serializeContextRestriction,
  type SubagentContextRestriction,
} from './context-restriction.mts';
import type { SubagentRole } from './types.mts';

export interface SubagentBindingRow {
  readonly conversationId: string;
  readonly parentConversationId: string;
  readonly parentTurnId: string;
  readonly callId: string;
  readonly title: string;
  readonly agentType: SubagentRole;
  readonly focusLabel: string | null;
  readonly summaryText: string | null;
  readonly closedAt: string | null;
  readonly createdAt: string;
  readonly contextRestrictionJson: string | null;
}

export async function hasSubagentBindingsTable(db: Connection): Promise<boolean> {
  const row = await db.get<{ readonly present: number | bigint }>(
    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_subagent_bindings') AS present",
  );
  return row?.present === 1 || row?.present === 1n;
}

export async function hasContextRestrictionColumn(db: Connection): Promise<boolean> {
  if (!(await hasSubagentBindingsTable(db))) {
    return false;
  }
  const cols = await db.all<{ readonly name: string }>(
    "PRAGMA table_info('agent_subagent_bindings')",
  );
  return cols.some(col => col.name === 'context_restriction_json');
}

export async function resolveConversationDepth(db: Connection, conversationId: string): Promise<number> {
  if (isNilUuid(conversationId)) {
    return 0;
  }
  const child = await subtasks.findByChild(db, conversationId);
  return child === null ? 0 : child.depth;
}

function decodeBindingRow(row: Readonly<Record<string, unknown>>): SubagentBindingRow {
  const rawRole = String(row.agent_type ?? 'explorer');
  const agentType: SubagentRole =
    rawRole === 'worker' || rawRole === 'default' ? rawRole : 'explorer';
  return {
    conversationId: String(row.conversation_id),
    parentConversationId: String(row.parent_conversation_id),
    parentTurnId: String(row.parent_turn_id),
    callId: String(row.call_id),
    title: String(row.title),
    agentType,
    focusLabel: row.focus_label == null ? null : String(row.focus_label),
    summaryText: row.summary_text == null ? null : String(row.summary_text),
    closedAt: row.closed_at == null ? null : String(row.closed_at),
    createdAt: String(row.created_at),
    contextRestrictionJson:
      row.context_restriction_json == null ? null : String(row.context_restriction_json),
  };
}

export async function getSubagentBinding(
  db: Connection,
  conversationId: string,
): Promise<SubagentBindingRow | null> {
  if (isNilUuid(conversationId) || !(await hasSubagentBindingsTable(db))) {
    return null;
  }
  const hasRestriction = await hasContextRestrictionColumn(db);
  const row = await db.get(
    hasRestriction
      ? `SELECT conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type,
                focus_label, summary_text, closed_at, created_at, context_restriction_json
           FROM agent_subagent_bindings
          WHERE conversation_id = ?1`
      : `SELECT conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type,
                focus_label, summary_text, closed_at, created_at
           FROM agent_subagent_bindings
          WHERE conversation_id = ?1`,
    [conversationId],
  );
  return row === undefined ? null : decodeBindingRow(row);
}

export async function listOpenSubagents(
  db: Connection,
  parentConversationId: string,
): Promise<SubagentBindingRow[]> {
  if (!(await hasSubagentBindingsTable(db))) {
    return [];
  }
  const hasRestriction = await hasContextRestrictionColumn(db);
  const rows = await db.all(
    hasRestriction
      ? `SELECT conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type,
                focus_label, summary_text, closed_at, created_at, context_restriction_json
           FROM agent_subagent_bindings
          WHERE parent_conversation_id = ?1 AND closed_at IS NULL
          ORDER BY created_at ASC`
      : `SELECT conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type,
                focus_label, summary_text, closed_at, created_at
           FROM agent_subagent_bindings
          WHERE parent_conversation_id = ?1 AND closed_at IS NULL
          ORDER BY created_at ASC`,
    [parentConversationId],
  );
  return rows.map(decodeBindingRow);
}

export async function getSubagentForParent(
  db: Connection,
  parentConversationId: string,
  agentId: string,
): Promise<SubagentBindingRow | null> {
  if (!(await hasSubagentBindingsTable(db))) {
    return null;
  }
  const hasRestriction = await hasContextRestrictionColumn(db);
  const row = await db.get(
    hasRestriction
      ? `SELECT conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type,
                focus_label, summary_text, closed_at, created_at, context_restriction_json
           FROM agent_subagent_bindings
          WHERE conversation_id = ?1 AND parent_conversation_id = ?2`
      : `SELECT conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type,
                focus_label, summary_text, closed_at, created_at
           FROM agent_subagent_bindings
          WHERE conversation_id = ?1 AND parent_conversation_id = ?2`,
    [agentId, parentConversationId],
  );
  return row === undefined ? null : decodeBindingRow(row);
}

export async function insertSubagentInTransaction(
  db: Connection,
  params: {
    readonly spec: SubtaskSpec;
    readonly parentTurnId: string;
    readonly callId: string;
    readonly title: string;
    readonly agentType: SubagentRole;
    readonly focusLabel: string | null;
    readonly contextRestriction?: SubagentContextRestriction;
  },
): Promise<void> {
  const safeTitle = params.title.trim().slice(0, 180) || 'Subagent';
  const restrictionJson = serializeContextRestriction(
    params.contextRestriction ?? defaultContextRestrictionForRole(params.agentType),
  );
  await db.exec('BEGIN IMMEDIATE');
  try {
    await db.run(
      'INSERT INTO agent_conversations(id, title, archived) VALUES (?1, ?2, 0)',
      [params.spec.child_conversation_id, safeTitle],
    );
    await subtasks.insert(db, params.spec);
    if (await hasSubagentBindingsTable(db)) {
      if (await hasContextRestrictionColumn(db)) {
        await db.run(
          `INSERT INTO agent_subagent_bindings(
             conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label, context_restriction_json
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
          [
            params.spec.child_conversation_id,
            params.spec.parent_conversation_id,
            params.parentTurnId,
            params.callId,
            safeTitle,
            params.agentType,
            params.focusLabel,
            restrictionJson,
          ],
        );
      } else {
        await db.run(
          `INSERT INTO agent_subagent_bindings(
             conversation_id, parent_conversation_id, parent_turn_id, call_id, title, agent_type, focus_label
           ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
          [
            params.spec.child_conversation_id,
            params.spec.parent_conversation_id,
            params.parentTurnId,
            params.callId,
            safeTitle,
            params.agentType,
            params.focusLabel,
          ],
        );
      }
    }
    await db.exec('COMMIT');
  } catch (cause) {
    if (db.inTransaction) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
    }
    throw cause;
  }
}

export async function recordSubagentTurnFinished(
  db: Connection,
  agentId: string,
  status: subtasks.Status,
  modelCallsUsed: number,
  toolCallsUsed: number,
  summaryText: string | null,
): Promise<void> {
  await db.exec('BEGIN IMMEDIATE');
  try {
    await db.run(
      `UPDATE agent_subtasks
          SET status = ?1,
              model_calls = ?2,
              tool_calls = ?3,
              finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE child_conversation_id = ?4`,
      [status, modelCallsUsed, toolCallsUsed, agentId],
    );
    if (summaryText !== null && (await hasSubagentBindingsTable(db))) {
      await db.run(
        'UPDATE agent_subagent_bindings SET summary_text = ?1 WHERE conversation_id = ?2',
        [summaryText.slice(0, 16000), agentId],
      );
    }
    await db.exec('COMMIT');
  } catch (cause) {
    if (db.inTransaction) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
    }
    throw cause;
  }
}

export async function reopenSubagentForFollowUpTurn(
  db: Connection,
  agentId: string,
  newContextSnapshotId: string,
): Promise<void> {
  await db.run(
    `UPDATE agent_subtasks
        SET status = 'running',
            finished_at = NULL,
            child_context_snapshot_id = ?1
      WHERE child_conversation_id = ?2`,
    [newContextSnapshotId, agentId],
  );
}

export async function closeSubagentsInTransaction(
  db: Connection,
  parentConversationId: string,
  agentIds: readonly string[],
): Promise<string[]> {
  if (agentIds.length === 0 || !(await hasSubagentBindingsTable(db))) {
    return [];
  }
  const closed: string[] = [];
  await db.exec('BEGIN IMMEDIATE');
  try {
    for (const agentId of agentIds) {
      const changed = await db.run(
        `UPDATE agent_subagent_bindings
            SET closed_at = COALESCE(closed_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
          WHERE conversation_id = ?1 AND parent_conversation_id = ?2`,
        [agentId, parentConversationId],
      );
      if (Number(changed.changes) > 0) {
        closed.push(agentId);
        await db.run(
          'UPDATE agent_conversations SET archived = 1 WHERE id = ?1',
          [agentId],
        );
      }
    }
    await db.exec('COMMIT');
  } catch (cause) {
    if (db.inTransaction) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
    }
    throw cause;
  }
  return closed;
}
