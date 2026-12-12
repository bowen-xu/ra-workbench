// Original proposal_applications/startup.rs, c54f796: retire process ownership without replaying file effects.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { WorkspaceError as E } from '../execution-workspaces.mts';
import { requireRecoveryIn, storage, type ApplicationScope } from '../proposal-applications.mts';
import { recoveryScope } from '../../workspace-scope.mts';

export async function recoverOnStartup(db: Connection): Promise<bigint> {
  return storage(async () => {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const rows = await db.all("select a.id,a.change_set_id,c.conversation_id,c.resource_id from agent_proposal_applications a join agent_change_sets c on c.id=a.change_set_id where a.direction='apply' and a.status='applying' order by a.id");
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
      const scopes: ApplicationScope[] = rows.map(row => ({
        operation: parse(row.id),
        proposal: parse(row.change_set_id),
        conversation: parse(row.conversation_id),
        workspaceResource: parse(row.resource_id),
      }));
      for (const scope of scopes) {
        await requireRecoveryIn(db, scope, recoveryScope(scope.workspaceResource));
      }
      await db.exec('COMMIT');
      return BigInt(scopes.length);
    } catch (cause) {
      await db.exec('ROLLBACK');
      throw cause;
    }
  });
}
