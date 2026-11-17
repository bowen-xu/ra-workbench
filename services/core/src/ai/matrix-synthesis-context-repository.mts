// Original core/ai/matrix_synthesis_context_repository.rs.
import type {Connection} from '../storage/connection.mts';
import type {AiMatrixSynthesisContext} from './model.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export async function insertMatrixSynthesisContext(tx: Connection, runId: string, context: AiMatrixSynthesisContext): Promise<void> {
  await tx.run(`insert into ai_matrix_synthesis_run_contexts
         (run_id, project_id, matrix_id, matrix_revision, view_kind, title,
          scope_note, created_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, context.projectId, context.matrixId, context.matrixRevision, context.viewKind, context.title, context.scopeNote]);
  for (const [ordinal, input] of context.inputs.entries()) await tx.run(`insert into ai_matrix_synthesis_input_cells
             (run_id, ordinal, cell_id, cell_revision, selection_reason, created_at)
             values (?1, ?2, ?3, ?4, ?5,
                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, BigInt(ordinal), input.objectId, input.objectRevision, trim(input.selectionReason)]);
}
export async function loadMatrixSynthesisContext(connection: Connection, runId: string): Promise<AiMatrixSynthesisContext | null> {
  const header = await connection.get(`select project_id, matrix_id, matrix_revision, view_kind, title, scope_note
             from ai_matrix_synthesis_run_contexts where run_id = ?1`, [runId]) as SqlRow | undefined;
  if (header === undefined) return null;
  const rows = await connection.all(`select cell_id, cell_revision, selection_reason
         from ai_matrix_synthesis_input_cells where run_id = ?1 order by ordinal`, [runId]) as SqlRow[];
  const scope = await connection.all(`select object_id from ai_scope_items
         where run_id = ?1 and item_kind = 'anchor' order by ordinal`, [runId]) as SqlRow[];
  return {projectId: text(header, 'project_id'), matrixId: text(header, 'matrix_id'), matrixRevision: integer(header, 'matrix_revision'), viewKind: text(header, 'view_kind'), title: text(header, 'title'), scopeNote: text(header, 'scope_note'),
    inputs: rows.map(row => ({objectKind: 'matrix_cell', objectId: text(row, 'cell_id'), objectRevision: integer(row, 'cell_revision'), selectionReason: text(row, 'selection_reason')})), evidenceAnchorIds: scope.map(row => text(row, 'object_id'))};
}
