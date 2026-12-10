// Original core/ai/generation_policy.rs, Workbench c54f796. Application-selected function values.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import type {AppHandle} from '../runtime/app-handle.mts';
import type {JsonCredentialStore} from './credential.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import type {AiRun, AiTaskSpecDraft, AiScopeItem, AiEvidenceBundle, AiEvidencePreview, AiMatrixSynthesisContext, AiMatrixSynthesisContextDraft, AiOverviewProfileContext} from './model.mts';
import type {CandidatePayload} from './candidate-contracts.mts';
import type {PaperTemplateRef} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
export type TaskEvidenceKind = 'Selection' | 'Pages' | 'Matrix';
export type TaskEvidencePreview = {readonly Selection: string} | {readonly Pages: string} | {readonly Matrix: readonly string[]};
export interface PreparedCandidate {readonly kind: string; readonly canonicalJson: string}
export interface SequenceCounter {load(): bigint; fetchAdd(value: bigint): bigint}
export type OverviewDispatch = (app: AppHandle, store: AppStore, credentials: JsonCredentialStore, run: AiRun, cancellation: CancellationSignal, sequence: SequenceCounter) => Promise<void>;
export interface GenerationPolicySource {
  readonly executeSuggestions: OverviewDispatch; readonly executeResearchTask: OverviewDispatch;
  taskShape(draft: AiTaskSpecDraft): void; taskScope(task: string, items: readonly AiScopeItem[]): void;
  matrixContext(db: Connection, draft: AiMatrixSynthesisContextDraft | null, items: readonly AiScopeItem[]): Promise<AiMatrixSynthesisContext | null>;
  evidencePreview(db: Connection, preview: TaskEvidencePreview): Promise<readonly AiEvidencePreview[]>;
  evidencePersist(db: Connection, kind: TaskEvidenceKind, run: string): Promise<AiEvidenceBundle>;
  readonly executeOverview?: OverviewDispatch;
  generated(db: Connection, run: string, evidence: AiEvidenceBundle, raw: string): Promise<PreparedCandidate>;
  revised(db: Connection, kind: string, candidate: string, run: string, evidence: AiEvidenceBundle, value: JsonValue): Promise<PreparedCandidate>;
  structured(kind: string, value: JsonValue, evidence: AiEvidenceBundle): JsonValue;
  decodeValue(value: JsonValue, allowed: ReadonlySet<string>): CandidatePayload;
  templateResolve(db: Connection, run: string, reference: PaperTemplateRef): Promise<AiOverviewProfileContext>;
  unreviewedFields(requested: readonly string[], active: readonly string[], expected: readonly string[]): readonly string[];
  editableTemplate(value: JsonValue): JsonValue;
}
