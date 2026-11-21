/** Complete original cfg(test) algorithm_runs::start and evolution::start bodies.
 * Existing production prepare/insert owners retain every SQL and policy algorithm. */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {KnowledgeSql} from '../../../../src/runtime-plugins/literature-knowledge-promotion/resources.mts';
import type {KnowledgePolicy} from '../../../../src/runtime-plugins/literature-knowledge-promotion/index.mts';
import * as algorithmRuns from '../../../../src/runtime-plugins/literature-knowledge-promotion/algorithm-runs.mts';
import * as evolution from '../../../../src/runtime-plugins/literature-knowledge-promotion/evolution.mts';
export async function algorithmRunStart(connection: Connection, sql: KnowledgeSql, algorithmKind: string, algorithmId: string, algorithmVersion: bigint, parameters: JsonValue, paperIds: readonly string[]): Promise<algorithmRuns.RunSnapshot> {
  const prepared = await algorithmRuns.prepare(connection, sql, parameters, paperIds);
  await algorithmRuns.insert(connection, sql, algorithmKind, algorithmId, algorithmVersion, prepared);
  return prepared.snapshot;
}
export async function evolutionStart<P>(connection: Connection, sql: KnowledgeSql, policy: KnowledgePolicy<P>, conceptId: string): Promise<algorithmRuns.RunSnapshot> {
  const prepared = await evolution.prepareStart(connection, sql, policy, conceptId);
  await evolution.insertStart(connection, sql, prepared);
  return prepared.snapshot;
}
