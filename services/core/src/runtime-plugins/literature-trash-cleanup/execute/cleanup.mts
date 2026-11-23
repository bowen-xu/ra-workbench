// Original execute/cleanup.rs. Prepare all relation writes before executing the first propagation pass.
import type {Connection} from '../../../storage/connection.mts';
import {PluginDataError, PreparedDataWrite} from '../../../data-interface/plugin-resources.mts';
import type {CheckedCleanupPlan} from '../plan.mts';
import {call, type TrashCleanupResources} from '../resources.mts';
import {ProblemFailure} from '../outcome.mts';
import {at, StageProblem, text} from '../execute.mts';
export async function remove(tx: Connection, resources: TrashCleanupResources, checked: CheckedCleanupPlan, item: string): Promise<void> {
  let plan; try {plan = checked.ready();} catch (cause) {if (!(cause instanceof ProblemFailure)) throw cause; throw new StageProblem('cleanup-plan', cause.problem);}
  await at('scope-root', () => resources.write(tx, 'root', text(item)));
  for (const table of plan.softOwners) await at('scope-soft', () => resources.write(tx, 'soft-' + table, [{kind: 'text', value: item}, {kind: 'text', value: table}]));
  const statements: PreparedDataWrite[] = [];
  try {
    for (const relation of plan.relations) {
      let resource; try {resource = resources.resourceId(relation.id);} catch (cause) {if (!(cause instanceof ProblemFailure)) throw cause; throw new StageProblem('collect-prepare', cause.problem);}
      try {statements.push(await PreparedDataWrite.prepareIn(tx, resource, call(resource, [{kind: 'text', value: item}, {kind: 'text', value: relation.child}, {kind: 'text', value: relation.parent}])));} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new StageProblem('collect-prepare', {kind: 'data', diagnostic: cause});}
    }
    for (;;) {let added = 0n; for (const statement of statements) {try {added += await statement.execute();} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new StageProblem('collect', {kind: 'data', diagnostic: cause});}} if (added === 0n) break;}
  } finally {for (const statement of statements) await statement.close().catch(() => {}); // Original Statement Drop does not replace a preceding SQL failure.
  }
  for (const [name, parentIndex] of resources.postSpecs()) {
    const args = text(item); if (parentIndex !== null) {const parent = plan.deleteTables[parentIndex]; if (parent === undefined) throw new StageProblem('post-scope', {kind: 'binding'}); args.push({kind: 'text', value: parent});} await at('post-scope', () => resources.write(tx, name, args));
  }
  for (const table of plan.deleteTables) await at('owned-delete', () => resources.write(tx, 'delete-' + table, [{kind: 'text', value: item}, {kind: 'text', value: table}]));
}
