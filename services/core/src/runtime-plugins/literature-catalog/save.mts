// Original literature_catalog/save.rs namespace and committed raw rows.
import type {CatalogItemRows} from '@research-assistant/workbench-backend-sdk/catalog';
export {SaveFailure, SaveOutcome, SafeDatabaseError} from './save/error.mts';
export type {SaveCause} from './save/error.mts';
export {persist, probeBegin} from './save/execute.mts';
export {SaveResources} from './save/resources.mts';
export {refreshSearch, save as saveInTransaction} from './save/steps.mts';
export interface CommittedCatalogRows {readonly itemId: string; readonly items: readonly CatalogItemRows[]}
