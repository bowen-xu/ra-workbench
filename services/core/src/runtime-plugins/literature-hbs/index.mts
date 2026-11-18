// Original literature_hbs/mod.rs, Workbench c54f796.
import type {Commit} from '../../hbs-storage.mts';
export * from './failure.mts';
export * from './operation.mts';
export {RuntimeHbsSources} from './policy.mts';
export {HbsReadingEvidenceResources} from './resources.mts';
export type HbsOperation = {readonly kind: 'readPreservation'} | {readonly kind: 'savePreservation'; readonly value: unknown} | {readonly kind: 'commit'; readonly value: Commit};
