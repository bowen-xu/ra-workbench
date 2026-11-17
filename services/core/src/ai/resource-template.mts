// Original core/ai/resource_template.rs. Global template references do not overload historical portrait IDs.
import type {Connection} from '../storage/connection.mts';
import {PaperTemplateSnapshotSerde, paperTemplateRefId, paperTemplateRefRevision} from '@research-assistant/workbench-backend-sdk/candidate-contracts/template';
import type {AiOverviewProfileContext} from './model.mts';
import type {PaperTemplateSnapshot} from './paper-template.mts';
import {validSnapshot} from './paper-template.mts';
import {AiError} from './error.mts';
import {text, integer, boolean, requiredRow, type SqlRow} from './sql-values.mts';
function context(paperId: string, selectionRevision: bigint, template: PaperTemplateSnapshot): AiOverviewProfileContext {
  if (!validSnapshot(template)) throw new AiError('InvalidInput', '阅读模板快照无效');
  return {paperId, selectionRevision, profileRefs: [], fieldKinds: template.fields.map(field => field.id), paperTemplate: template};
}
export async function insertRun(tx: Connection, run: string, value: AiOverviewProfileContext): Promise<void> {
  const template = value.paperTemplate; if (template === null) throw new AiError('TemporaryUnavailable'); let raw: string;
  try {raw = new TextDecoder().decode(PaperTemplateSnapshotSerde.encode(template));} catch {throw new AiError('TemporaryUnavailable');}
  await tx.run('insert into ai_resource_template_runs(run_id,paper_id,template_id,template_revision,selection_revision,template_json) values(?1,?2,?3,?4,?5,?6)', [run, value.paperId, paperTemplateRefId(template.reference), paperTemplateRefRevision(template.reference), value.selectionRevision, raw]);
}
export async function loadRun(db: Connection, run: string): Promise<AiOverviewProfileContext | null> {
  if (!boolean(await requiredRow(db, "select exists(select 1 from sqlite_master where type='table' and name='ai_resource_template_runs') as value", []), 'value')) return null;
  const row = await db.get('select paper_id,selection_revision,template_json from ai_resource_template_runs where run_id=?1', [run]) as SqlRow | undefined; if (row === undefined) return null;
  let template; try {template = PaperTemplateSnapshotSerde.decode(new TextEncoder().encode(text(row, 'template_json')));} catch {throw new AiError('TemporaryUnavailable');}
  return context(text(row, 'paper_id'), integer(row, 'selection_revision'), template);
}
