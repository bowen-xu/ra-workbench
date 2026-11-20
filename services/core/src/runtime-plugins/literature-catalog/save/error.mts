// Original literature_catalog/save/error.rs. Safe failure identity retains transaction outcome.
import type {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
export {SafeDatabaseError};
import type {SaveOutcome as WireSaveOutcome} from './error.wire.mts';
export type SaveOutcome = WireSaveOutcome;
export const SaveOutcome = {NotStarted: {status: 'notStarted'}, RolledBack: {status: 'rolledBack'}, Unknown: {status: 'unknown'}, Committed: (itemId: string): SaveOutcome => ({status: 'committed', itemId})} as const;
export type SaveCause = {kind: 'data'; diagnostic: PluginDataError} | {kind: 'database'; diagnostic: SafeDatabaseError};
export function displaySaveCause(cause: SaveCause): string {return cause.kind === 'data' ? `${cause.diagnostic}: ${cause.diagnostic.safeCause}` : String(cause.diagnostic);}
export class SaveFailure extends Error {
  rollbackError: SafeDatabaseError | null = null;
  constructor(override readonly cause: SaveCause, readonly outcome: SaveOutcome) {super(displaySaveCause(cause)); this.name = 'SaveFailure';}
  static database(cause: SafeDatabaseError, outcome: SaveOutcome): SaveFailure {return new SaveFailure({kind: 'database', diagnostic: cause}, outcome);}
  toJSON() {return {cause: {kind: this.cause.kind, diagnostic: this.cause.diagnostic.toJSON()}, outcome: this.outcome, ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError.toJSON()})};}
  override toString(): string {return displaySaveCause(this.cause) + (this.rollbackError === null ? '' : ` / rollback: ${this.rollbackError}`);}
}
