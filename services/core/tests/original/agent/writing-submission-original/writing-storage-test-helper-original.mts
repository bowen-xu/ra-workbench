/** Original writing_submission.rs cfg(test) WritingStorageError::as_inner body; test-build-only helper. */
import type {WritingStorageError} from '../../../../src/agent/writing-submission.mts';
export function asInner(error: WritingStorageError) {return error.failure;}
