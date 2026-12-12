// Original submissions/images.rs, c54f796: frozen image receipts share the admission transaction.
import { createHash } from 'node:crypto';
import { SubmissionError, validateSubmissionImages, validateSubmissionInputWithImageReferences, type SubmissionImage, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../../storage/connection.mts';
import { ensureNoChildCleanup, insertValidatedSql, readSql, readImagesSql } from './sql.mts';
import { SqlRepositoryError } from '../sql-error.mts';
import { read, readImageManifest, insertValidated, insertImageManifest, submissionRepositoryError } from '../submissions.mts';

export async function insertInWithImages(tx: Connection, conversation: string, request: string, input: SubmissionInput, images: readonly SubmissionImage[]): Promise<SubmissionRecord> {
  try {
    await ensureNoChildCleanup(tx, conversation);
  } catch (error) {
    throw submissionRepositoryError(error);
  }
  validateSubmissionImages(images);
  const references = images.map((image, ordinal) => {
    if (createHash('sha256').update(image.bytes).digest('hex') !== image.sha256) {
      throw new SubmissionError('InvalidInput');
    }
    return {
      source_id: image.source_id,
      content_sha256: image.sha256,
      media_type: image.media_type,
      byte_size: BigInt(image.bytes.length),
      ordinal,
    };
  });
  validateSubmissionInputWithImageReferences(input, references);
  const old = await read(tx, conversation, request);
  if (old !== null) {
    if (ownedValueEqual(old.input, input) && ownedValueEqual(await readImageManifest(tx, conversation, request), references)) {
      return old;
    }
    throw new SubmissionError('Conflict');
  }
  const record = await insertValidated(tx, conversation, request, input);
  await insertImageManifest(tx, conversation, request, images);
  return record;
}
/** The same record and manifest for the transaction in which a package settles a
 * preparation through a Core participant. The steps are `insertInWithImages`'s, but a SQL
 * failure keeps its evidence to the owning safe boundary — `Sql` carrying the driver's
 * error, as `insertInSql` keeps it — where `insertInWithImages` reports the record as
 * unavailable; the participant names SQLite's codes from it. */
export async function insertWithImagesSql(tx: Connection, conversation: string, request: string, input: SubmissionInput, images: readonly SubmissionImage[]): Promise<SubmissionRecord> {
  const refused = (error: unknown): SqlRepositoryError<SubmissionError> => {
    if (error instanceof SqlRepositoryError)
      return error;
    return SqlRepositoryError.domain(error as SubmissionError);
  };
  try {
    await ensureNoChildCleanup(tx, conversation);
    try {
      validateSubmissionImages(images);
    } catch (error) {
      throw refused(error);
    }
    const references = images.map((image, ordinal) => {
      if (createHash('sha256').update(image.bytes).digest('hex') !== image.sha256) {
        throw SqlRepositoryError.domain(new SubmissionError('InvalidInput'));
      }
      return {
        source_id: image.source_id,
        content_sha256: image.sha256,
        media_type: image.media_type,
        byte_size: BigInt(image.bytes.length),
        ordinal,
      };
    });
    try {
      validateSubmissionInputWithImageReferences(input, references);
    } catch (error) {
      throw refused(error);
    }
    const old = await readSql(tx, conversation, request);
    if (old !== null) {
      if (ownedValueEqual(old.input, input) && ownedValueEqual(await readImagesSql(tx, conversation, request), references)) {
        return old;
      }
      throw SqlRepositoryError.domain(new SubmissionError('Conflict'));
    }
    const record = await insertValidatedSql(tx, conversation, request, input);
    for (const [ordinal, image] of images.entries()) {
      await tx.run('insert into agent_submission_images(conversation_id,request_id,source_id,content_sha256,media_type,byte_size,ordinal) values(?1,?2,?3,?4,?5,?6,?7)', [
        conversation,
        request,
        image.source_id,
        image.sha256,
        image.media_type,
        BigInt(image.bytes.length),
        ordinal,
      ]);
    }
    return record;
  } catch (error) {
    if (error instanceof SqlRepositoryError)
      throw error;
    throw SqlRepositoryError.sql(error);
  }
}
