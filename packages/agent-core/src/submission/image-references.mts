// Original immutable image metadata from submission/image_references.rs, Workbench c54f796.
import { SubmissionError } from '@research-assistant/agent-api';
import { rustTrim, utf8Length } from '../primitives.mts';

export interface SubmissionImageReference {
  readonly source_id: string;
  readonly content_sha256: string;
  readonly media_type: string;
  readonly byte_size: bigint;
  readonly ordinal: number;
}

export function validateImageReferences(images: readonly SubmissionImageReference[]): void {
  const invalid = (): never => {
    throw new SubmissionError('InvalidInput');
  };
  if (images.length > 64)
    invalid();
  const sources = new Set<string>(), hashes = new Set<string>();
  for (const [ordinal, image] of images.entries()) {
    if (rustTrim(image.source_id) === '' || utf8Length(image.source_id) > 1024n || image.media_type !== 'image/png'
      || !/^[0-9a-f]{64}$/u.test(image.content_sha256) || image.byte_size === 0n || image.byte_size > 20n * 1024n * 1024n
      || image.ordinal !== ordinal || sources.has(image.source_id) || hashes.has(image.content_sha256)) {
      invalid();
    }
    sources.add(image.source_id);
    hashes.add(image.content_sha256);
  }
}
