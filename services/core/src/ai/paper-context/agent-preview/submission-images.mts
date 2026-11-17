// Original core/ai/paper_context/agent_preview/submission_images.rs, Workbench c54f796.
import type {Connection} from '../../../storage/connection.mts';
import {PaperReadingFacts} from '../../reading-support.mts';
import type {PaperContextPreview} from '../../paper-reading-contracts.mts';
import {validateImageReferences, type SubmissionImageReference} from '@research-assistant/agent-core/submission';
export async function submissionImageReferencesFromPreview(preview: PaperContextPreview, db: Connection): Promise<SubmissionImageReference[]> {
  const references: SubmissionImageReference[] = []; for (const item of preview.items.filter(value => value.item.kind === 'picture')) {const hash = item.item.imageContentSha256; if (hash === null) throw 'unavailable'; let metadata; try {metadata = await new PaperReadingFacts(db).imageMetadata(hash);} catch {throw 'unavailable';} references.push({source_id: item.sourceId, content_sha256: hash, media_type: metadata.mimeType, byte_size: metadata.byteSize, ordinal: references.length});} try {validateImageReferences(references);} catch {throw 'corrupt';} return references;
}
