// Original metadata/outcome.rs; preserve the first save and every completed autocommit statement.
import type {MetadataRejectionV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {SafeDatabaseError} from '../native/safe-database-error.mts';
import type {SaveOutcome} from '../literature-catalog/save.mts';
import {native} from './diagnostics.mts';
export type {MetadataPhaseOutcome} from './outcome.wire.mts';
import type {MetadataPhaseOutcome} from './outcome.wire.mts';
export type MetadataProblem = {kind: 'domain'; diagnostic: MetadataRejectionV1} | {kind: 'data'; diagnostic: PluginDataError} | {kind: 'database'; diagnostic: SafeDatabaseError} | {kind: 'binding'} | {kind: 'owner'; diagnostic: string} | {kind: 'connector'; diagnostic: string};
export class MetadataFailure extends Error {
  firstSave: SaveOutcome | null = null; itemId: string | null = null; completedStatements: string[] = []; rollbackError: SafeDatabaseError | null = null;
  constructor(readonly phase: string, readonly problem: MetadataProblem, readonly outcome: MetadataPhaseOutcome) {super(`metadata_failed (${phase})`); this.name = 'MetadataFailure';}
  native() {return native(this);}
  toJSON() {return {phase: this.phase, problem: this.problem, outcome: this.outcome, ...(this.firstSave === null ? {} : {firstSave: this.firstSave}), ...(this.itemId === null ? {} : {itemId: this.itemId}), completedStatements: this.completedStatements, ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError.toJSON()})};}
  override toString(): string {return this.message;}
}
