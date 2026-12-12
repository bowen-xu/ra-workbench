// Original repository/mcp_approvals.rs, c54f796: revision-bound MCP consent receipts contain no secrets/process details.
import { hasControl, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import { SqlRepositoryError } from './sql-error.mts';

export class ApprovalError extends Error {
  constructor(readonly code: 'Storage' | 'Invalid') {
    super(code === 'Storage' ? 'MCP approval storage unavailable' : 'invalid MCP approval');
  }
}

export interface Approval {
  readonly server_id: string;
  readonly environment_id: string;
  readonly revision: string;
}
const valid = (value: string): boolean => rustTrim(value) !== '' && utf8Length(value) <= 256n && !hasControl(value);

function validate(value: Approval): void {
  if (![value.server_id, value.environment_id, value.revision].every(valid)) {
    throw new ApprovalError('Invalid');
  }
}

async function sql<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof ApprovalError ? cause : new ApprovalError('Storage');
  }
}

export async function upsert(db: Connection, approval: Approval): Promise<void> {
  validate(approval);
  return upsertIn(db, approval);
}

async function upsertIn(db: Connection, approval: Approval): Promise<void> {
  await sql(() => db.run("insert into agent_mcp_approvals(server_id,environment_id,revision) values(?1,?2,?3) on conflict(server_id) do update set environment_id=excluded.environment_id, revision=excluded.revision, approved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')", [approval.server_id, approval.environment_id, approval.revision]));
}

export async function reconcile(db: Connection, configuredServerIds: readonly string[], approvals: readonly Approval[]): Promise<void> {
  if (!configuredServerIds.every(valid) || new Set(configuredServerIds).size !== configuredServerIds.length) {
    throw new ApprovalError('Invalid');
  }
  const configured = new Set(configuredServerIds);
  const approved = new Set(approvals.map(value => value.server_id));
  if (approvals.length !== approved.size || [...approved].some(id => !configured.has(id))) {
    throw new ApprovalError('Invalid');
  }
  for (const value of approvals)
    validate(value);
  await sql(async () => {
    await db.exec('BEGIN DEFERRED');
    try {
      if (configured.size === 0) {
        await db.run('delete from agent_mcp_approvals');
      } else {
        for (const id of configuredServerIds) {
          if (!approved.has(id)) {
            await db.run('delete from agent_mcp_approvals where server_id=?1', [id]);
          }
        }
        await db.run(`delete from agent_mcp_approvals where server_id not in (${configuredServerIds.map(() => '?').join(',')})`, [...configuredServerIds]);
      }
      for (const value of approvals)
        await upsertIn(db, value);
      await db.exec('COMMIT');
    } catch (cause) {
      await db.exec('ROLLBACK');
      throw cause;
    }
  });
}

export async function readSql(db: Connection, serverId: string): Promise<Approval | null> {
  if (!valid(serverId)) {
    throw SqlRepositoryError.domain(new ApprovalError('Invalid'));
  }
  try {
    const row = await db.get('select server_id,environment_id,revision from agent_mcp_approvals where server_id=?1', [serverId]);
    return row === undefined ? null : {
      server_id: String(row.server_id),
      environment_id: String(row.environment_id),
      revision: String(row.revision),
    };
  } catch (cause) {
    throw SqlRepositoryError.sql(cause);
  }
}

export async function read(db: Connection, serverId: string): Promise<Approval | null> {
  try {
    return await readSql(db, serverId);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.domainOr(new ApprovalError('Storage'));
    }
    throw cause;
  }
}

export async function revoke(db: Connection, serverId: string): Promise<void> {
  if (!valid(serverId))
    throw new ApprovalError('Invalid');
  await sql(() => db.run('delete from agent_mcp_approvals where server_id=?1', [serverId]));
}
