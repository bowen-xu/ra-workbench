// Original metadata/outcome.rs; preserve the first save and every completed autocommit statement.
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MetadataFailureSerde} from './outcome.wire.mts';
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
  clone(): MetadataFailure {
    const problem: MetadataProblem = this.problem.kind === 'data' ? {kind: 'data', diagnostic: this.problem.diagnostic.clone()}
      : this.problem.kind === 'database' ? {kind: 'database', diagnostic: this.problem.diagnostic.clone()}
      : this.problem.kind === 'domain' ? {kind: 'domain', diagnostic: structuredClone(this.problem.diagnostic)} : {...this.problem};
    const copy = new MetadataFailure(this.phase, problem, {...this.outcome});
    copy.firstSave = this.firstSave === null ? null : {...this.firstSave}; copy.itemId = this.itemId;
    copy.completedStatements = [...this.completedStatements]; copy.rollbackError = this.rollbackError?.clone() ?? null; return copy;
  }
  toJSON(): JsonValue {return writeShape(MetadataFailureSerde.shape, {phase: this.phase, problem: this.problem, outcome: this.outcome, firstSave: this.firstSave, itemId: this.itemId, completedStatements: this.completedStatements, rollbackError: this.rollbackError});}
  override toString(): string {return this.message;}
}
