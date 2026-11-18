// Original literature_matrix/context.rs. Revision reads interleave with selected pure decisions.
import type {AiMatrixSynthesisContext, AiMatrixSynthesisContextDraft} from '@research-assistant/workbench-backend-sdk/generation';
import type {MatrixContextInputV1, MatrixContextDecisionV1, MatrixCellObservationV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/matrix';
import {EvidenceMatrixCellDraftSerde} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import {AiError} from '../../ai/error.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import {required, optional, text, integer} from './repository.mts';
import {MatrixError} from './error.mts';
const ASSETS = [['matrix-synthesis-matches.v1.sql', '4c0ddab235f558219d7d75d4a1f8a33d85781d36fc7cdbe9a46f554d6a7e3f4b'], ['matrix-synthesis-cell.v1.sql', '3c5ade2b1a99c33750bca885f70801a0418a71be384834383b1e6729c5c2be5f']] as const;
export class MatrixContextSql {
  private constructor(private readonly statements: readonly [string, string]) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<MatrixContextSql> {const statements: string[] = []; for (const [name, hash] of ASSETS) statements.push(await loadText(catalog, package_, 'literature_library', `data/${name}`, hash)); return new MatrixContextSql(statements as [string, string]);}
  async resolve<E = AiError>(db: Connection, draft: AiMatrixSynthesisContextDraft | null, scope: readonly (readonly [string, string])[], decide: (input: MatrixContextInputV1) => MatrixContextDecisionV1 | Promise<MatrixContextDecisionV1>, fromAi: (error: AiError) => E = error => error as E): Promise<AiMatrixSynthesisContext | null> {
    if (draft === null) return null; validated(await decide({kind: 'header', draft: structuredClone(draft)}), fromAi);
    let matches; try {matches = await required(db, trim(this.statements[0]), [draft.matrixId, draft.projectId, draft.matrixRevision], row => integer(row, 0) !== 0n);} catch (cause) {throw fromAi(databaseError(cause));} validated(await decide({kind: 'revision', matches}), fromAi);
    const ids: string[] = [], cells: MatrixCellObservationV1[] = [];
    for (const input of draft.inputs) {validated(await decide({kind: 'input', input: structuredClone(input), priorCellIds: [...ids]}), fromAi); ids.push(input.objectId); let value;
      try {value = await optional(db, trim(this.statements[1]), [input.objectId, input.objectRevision, draft.matrixId], row => [text(row, 0), text(row, 1)] as const);} catch (cause) {throw fromAi(databaseError(cause));}
      if (value === null) throw fromAi(new AiError('InvalidInput', '多文献综合输入 revision 不属于所选矩阵')); const [paperId, json] = value; let snapshot; try {snapshot = EvidenceMatrixCellDraftSerde.decode(Buffer.from(json));} catch {throw fromAi(new AiError('InvalidInput', '矩阵单元 revision 无法解码'));}
      validated(await decide({kind: 'coverage', snapshot: structuredClone(snapshot)}), fromAi); cells.push({paperId, snapshot});
    }
    const decision = await decide({kind: 'finish', draft: structuredClone(draft), cells, scope}); if (decision.kind !== 'resolved') throw fromAi(new AiError('TemporaryUnavailable')); if ('Err' in decision.result) throw fromAi(AiError.fromAnalysisWorkflow(decision.result.Err)); return decision.result.Ok;
  }
}
function validated<E>(decision: MatrixContextDecisionV1, fromAi: (error: AiError) => E): void {if (decision.kind !== 'validated') throw fromAi(new AiError('TemporaryUnavailable')); if (decision.rejection !== null) throw fromAi(AiError.fromAnalysisWorkflow(decision.rejection));}
function databaseError(cause: unknown): AiError {return AiError.fromDatabase(cause instanceof MatrixError && cause.kind === 'Database' ? cause.detail : cause);}
function trim(sql: string): string {return sql.replace(/\n+$/u, '');}
