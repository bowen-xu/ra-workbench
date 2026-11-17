// Original core/ai/generation_policy.rs, Workbench c54f796. Application-selected function values.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {ApplicationEventTransport} from '../runtime-events.mts';
import type {AgentModelResolver} from '../agent/model.mts';
import type {AgentSessionService} from '../agent/service.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {AiRun, AiTaskSpecDraft, AiScopeItem, AiEvidenceBundle, AiMatrixSynthesisContext, AiOverviewProfileContext} from './model.mts';
import type {CandidatePayload} from './candidate-contracts.mts';
import type {PaperTemplateRef, DoclingPaperOverviewDraft} from './paper-analysis-contracts.mts';
import type {TaskEvidencePreview, AiEvidencePreview, TaskEvidenceKind, AiMatrixSynthesisContextDraft} from './task-evidence-support.mts';
import type {PreparePaperSubmission} from './generation-hooks.mts';
import {AiError} from './error.mts';
import {loadOverviewProfile} from './overview-profile-repository.mts';
import {loadMatrixSynthesisContext} from './matrix-synthesis-context-repository.mts';
import {listOverviewFieldConfirmations} from './overview-confirmation-repository.mts';
export interface PreparedCandidate {readonly kind: string; readonly canonicalJson: string}
export interface SequenceCounter {load(): bigint; fetchAdd(value: bigint): bigint}
export type OverviewDispatch = (app: ApplicationEventTransport, store: AppStore, credentials: JsonCredentialStore, run: AiRun, cancellation: CancellationSignal, sequence: SequenceCounter) => Promise<void>;
export type DoclingDispatch = (store: AppStore, credentials: JsonCredentialStore, resolver: AgentModelResolver, draft: DoclingPaperOverviewDraft,
  cancellation: CancellationSignal | null, sessions: AgentSessionService | null) => Promise<AiRun>;
export interface GenerationPolicySource {
  readonly executeSuggestions: OverviewDispatch; readonly executeResearchTask: OverviewDispatch;
  taskShape(draft: AiTaskSpecDraft): void; taskScope(task: string, items: readonly AiScopeItem[]): void;
  matrixContext(db: Connection, draft: AiMatrixSynthesisContextDraft | null, items: readonly AiScopeItem[]): Promise<AiMatrixSynthesisContext | null>;
  evidencePreview(db: Connection, preview: TaskEvidencePreview): Promise<readonly AiEvidencePreview[]>;
  evidencePersist(db: Connection, kind: TaskEvidenceKind, run: string): Promise<AiEvidenceBundle>;
  readonly executeOverview: OverviewDispatch; readonly runDocling: DoclingDispatch; readonly prepareSubmission: PreparePaperSubmission;
  generated(db: Connection, run: string, evidence: AiEvidenceBundle, raw: string): Promise<PreparedCandidate>;
  revised(db: Connection, kind: string, candidate: string, run: string, evidence: AiEvidenceBundle, value: JsonValue): Promise<PreparedCandidate>;
  structured(kind: string, value: JsonValue, evidence: AiEvidenceBundle): JsonValue;
  decodeValue(value: JsonValue, allowed: ReadonlySet<string>): CandidatePayload;
  templateResolve(db: Connection, run: string, reference: PaperTemplateRef): Promise<AiOverviewProfileContext>;
  unreviewedFields(requested: readonly string[], active: readonly string[], expected: readonly string[]): readonly string[];
  editableTemplate(value: JsonValue): JsonValue;
}
/** Borrowed fixed facts; domain callbacks receive no connection or transaction owner. */
export class CandidateValidationFacts {
  constructor(private readonly db: Connection) {}
  async runOutput(runId: string): Promise<readonly [string, string | null]> {
    try {
      const row = await this.db.get(`select r.task_kind, s.candidate_kind
             from ai_runs r left join ai_suggestion_run_contexts s on s.run_id = r.id
             where r.id = ?1`, [runId]) as Record<string, unknown> | undefined;
      if (row === undefined) throw new AiError('InvalidInput', '找不到候选来源运行');
      if (typeof row.task_kind !== 'string' || row.candidate_kind !== null && typeof row.candidate_kind !== 'string') throw new TypeError('Invalid column type');
      return [row.task_kind, row.candidate_kind];
    } catch (cause) {if (cause instanceof AiError) throw cause; throw AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
  }
  overviewProfile(run: string): Promise<AiOverviewProfileContext | null> {return loadOverviewProfile(this.db, run);}
  matrixContext(run: string): Promise<AiMatrixSynthesisContext | null> {return loadMatrixSynthesisContext(this.db, run);}
  async activeConfirmedFields(candidate: string): Promise<readonly (readonly [string, string])[]> {
    return (await listOverviewFieldConfirmations(this.db, candidate)).filter(field => field.active).map(field => [field.fieldKind, field.fieldPayloadHash] as const);
  }
}
