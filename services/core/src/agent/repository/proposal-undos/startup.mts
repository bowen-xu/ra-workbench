// Original proposal_undos/startup.rs, c54f796: retire interrupted undo ownership without touching prepared baselines.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E } from '../execution-workspaces.mts';
import { storage, type ApplicationScope } from '../proposal-applications.mts';
import { requireRecoveryIn } from '../proposal-undos.mts';
import { recoveryScope } from '../../workspace-scope.mts';

export async function recoverOnStartup(db: Connection): Promise<bigint> {
  return storage(async () => {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const rows = await db.all("select u.operation_id,u.original_operation_id,a.change_set_id,c.conversation_id,c.resource_id from agent_proposal_undos u join agent_proposal_applications a on a.id=u.operation_id join agent_change_sets c on c.id=a.change_set_id where a.status='applying' order by u.operation_id");
      const parse = (value: unknown) => {
        try {
          const id = stringifyUuid(parseUuid(String(value)));
          if (isNilUuid(id))
            throw new Error();
          return id;
        } catch {
          throw new E('Conflict');
        }
      };
      const scopes: readonly (readonly [string, ApplicationScope])[] = rows.map(row => [
        parse(row.operation_id),
        {
          operation: parse(row.original_operation_id),
          proposal: parse(row.change_set_id),
          conversation: parse(row.conversation_id),
          workspaceResource: parse(row.resource_id),
        },
      ]);
      for (const [operation, original] of scopes) {
        await requireRecoveryIn(db, original, operation, recoveryScope(original.workspaceResource));
      }
      await db.exec('COMMIT');
      return BigInt(scopes.length);
    } catch (cause) {
      await db.exec('ROLLBACK');
      throw cause;
    }
  });
}
