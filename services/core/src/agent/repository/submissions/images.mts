// Original submissions/images.rs, c54f796: frozen image receipts share the admission transaction.
import {createHash} from 'node:crypto'; import {SubmissionError, validateSubmissionImages, validateSubmissionInputWithImageReferences, type SubmissionImage, type SubmissionInput, type SubmissionRecord} from '@research-assistant/agent-core/submission';
import {ownedValueEqual} from '@research-assistant/agent-core/primitives'; import type {Connection} from '../../../storage/connection.mts';
import {ensureNoChildCleanup} from './sql.mts'; import {read, readImageManifest, insertValidated, insertImageManifest, submissionRepositoryError} from '../submissions.mts';
export async function insertInWithImages(tx: Connection, conversation: string, request: string, input: SubmissionInput, images: readonly SubmissionImage[]): Promise<SubmissionRecord> {
  try {await ensureNoChildCleanup(tx, conversation);} catch (error) {throw submissionRepositoryError(error);}
  validateSubmissionImages(images); const references = images.map((image, ordinal) => {if (createHash('sha256').update(image.bytes).digest('hex') !== image.sha256) throw new SubmissionError('InvalidInput'); return {source_id: image.source_id, content_sha256: image.sha256, media_type: image.media_type, byte_size: BigInt(image.bytes.length), ordinal};});
  validateSubmissionInputWithImageReferences(input, references); const old = await read(tx, conversation, request);
  if (old !== null) {if (ownedValueEqual(old.input, input) && ownedValueEqual(await readImageManifest(tx, conversation, request), references)) return old; throw new SubmissionError('Conflict');}
  const record = await insertValidated(tx, conversation, request, input); await insertImageManifest(tx, conversation, request, images); return record;
}
