// Original core/ai/overview_evidence_repository.rs.
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {AiEvidenceBundle, AiEvidencePreview} from './task-evidence-support.mts';
export function previewOverviewEvidence(policy: GenerationPolicySource, connection: Connection, attachmentId: string): Promise<readonly AiEvidencePreview[]> {return policy.evidencePreview(connection, {Pages: attachmentId});}
export function previewFrozenOverviewEvidence(bundle: AiEvidenceBundle): AiEvidencePreview[] {return bundle.items.map(item => ({citationKey: item.citationKey, anchorId: item.anchorId, paperTitle: item.paperTitle, attachmentId: item.attachmentId, contentSha256: item.contentSha256, pageIndex: item.pageIndex, pageLabel: item.pageLabel, quoteExact: item.quoteExact, contextText: item.contextText, relationKind: item.relationKind}));}
