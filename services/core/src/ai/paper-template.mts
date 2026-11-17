// Original core/ai/paper_template.rs. Native policy resolves new references; historical snapshots remain immutable.
import type {Connection} from '../storage/connection.mts';
import {PaperTemplateSnapshotSerde, paperTemplateRefId, paperTemplateRefRevision} from '@research-assistant/workbench-backend-sdk/candidate-contracts/template';
import type {AiOverviewProfileContext} from './model.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {PaperTemplateRef} from './paper-analysis-contracts.mts';
import {validTemplateSnapshot} from './candidate-contracts.mts';
import {AiError} from './error.mts';
import * as resourceTemplate from './resource-template.mts';
import {text, type SqlRow} from './sql-values.mts';
export type {PaperTemplateRef};
export type {PaperTemplateSnapshot} from './candidate-contracts.mts';
export {validTemplateSnapshot as validSnapshot};
export function resolve(policy: GenerationPolicySource, connection: Connection, paper: string, reference: PaperTemplateRef): Promise<AiOverviewProfileContext> {return policy.templateResolve(connection, paper, reference);}
export async function insertRun(tx: Connection, runId: string, context: AiOverviewProfileContext): Promise<void> {
  const template = context.paperTemplate; if (template === null) throw new AiError('TemporaryUnavailable');
  if ('templateResourceId' in template.reference) return resourceTemplate.insertRun(tx, runId, context);
  let raw: string; try {raw = new TextDecoder().decode(PaperTemplateSnapshotSerde.encode(template));} catch {throw new AiError('TemporaryUnavailable');}
  await tx.run(`insert into ai_overview_template_runs (run_id, paper_id, portrait_candidate_id, portrait_revision, template_json, created_at)
        values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, context.paperId, paperTemplateRefId(template.reference), paperTemplateRefRevision(template.reference), raw]);
}
export async function loadRun(connection: Connection, runId: string): Promise<AiOverviewProfileContext | null> {
  const resource = await resourceTemplate.loadRun(connection, runId); if (resource !== null) return resource;
  const row = await connection.get('select paper_id, template_json from ai_overview_template_runs where run_id = ?1', [runId]) as SqlRow | undefined; if (row === undefined) return null;
  let template; try {template = PaperTemplateSnapshotSerde.decode(new TextEncoder().encode(text(row, 'template_json')));} catch {throw new AiError('TemporaryUnavailable');}
  if (!validTemplateSnapshot(template)) throw new AiError('TemporaryUnavailable');
  return {paperId: text(row, 'paper_id'), selectionRevision: paperTemplateRefRevision(template.reference), profileRefs: [], fieldKinds: template.fields.map(field => field.id), paperTemplate: template};
}
