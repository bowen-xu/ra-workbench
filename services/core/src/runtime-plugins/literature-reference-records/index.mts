// Original literature_reference_records/mod.rs. Core owns SQL/log, identity and transaction settlement.
import type {ReferenceRecord, ReferenceRecordDraft} from '@research-assistant/workbench-backend-sdk/reference-records';
export * as acceptance from './acceptance.mts';
export * as commands from './commands.mts';
export {list} from './data.mts';
export {save} from './execute.mts';
export {ReferenceFailure, ReferenceProgress} from './outcome.mts';
export type {ReferenceOutcome, ReferenceProblem} from './outcome.mts';
export {ReferenceResources} from './resources.mts';
export type ReferenceRequest = {kind: 'list'; paperId: string} | {kind: 'save'; draft: ReferenceRecordDraft};
export type ReferenceResult = {kind: 'records'; records: readonly ReferenceRecord[]} | {kind: 'record'; record: ReferenceRecord};
