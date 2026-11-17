// Original core/ai/matrix_synthesis_evidence_repository.rs.
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {AiEvidencePreview} from './task-evidence-support.mts';
export function previewMatrixSynthesisEvidence(policy: GenerationPolicySource, connection: Connection, anchorIds: readonly string[]): Promise<readonly AiEvidencePreview[]> {return policy.evidencePreview(connection, {Matrix: anchorIds});}
