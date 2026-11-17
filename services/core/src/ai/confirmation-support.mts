// Original core/ai/confirmation_support.rs. Borrowed handles never settle or acquire a database owner.
import type {Connection} from '../storage/connection.mts';
import type {AiCandidate, AiOverviewConfirmationBatch, AiOverviewFieldConfirmation} from './model.mts';
import * as ledger from './overview-confirmation-repository.mts';
import {getCandidate, ensureSharedTurnCompletedForCandidate} from './candidate-repository.mts';
export type {AiCandidate, AiOverviewConfirmationBatch, AiOverviewConfirmationResult, AiOverviewConfirmationUndoDraft, AiOverviewFieldConfirmation, AiOverviewFieldConfirmationDraft, AiPaperReviewConfirmationBatch, AiPaperReviewConfirmationDraft, AiPaperReviewConfirmationResult, AiPaperReviewConfirmationUndoDraft, AiPaperReviewMetadataConfirmation, AiPaperReviewOverviewTargetDraft} from './model.mts';
export type {BatchInsert, FieldInsert} from './overview-confirmation-repository.mts';
export class ConfirmationFacts {
  constructor(private readonly db: Connection) {}
  candidate(id: string): Promise<AiCandidate> {return getCandidate(this.db, id);}
  requireCompletedTurn(id: string): Promise<void> {return ensureSharedTurnCompletedForCandidate(this.db, id);}
  storedReviewState(id: string): Promise<string> {return ledger.storedReviewState(this.db, id);}
  batchForKey(key: string): Promise<string | null> {return ledger.batchForKey(this.db, key);}
  batch(id: string): Promise<AiOverviewConfirmationBatch> {return ledger.loadConfirmationBatch(this.db, id);}
  fields(id: string): Promise<AiOverviewFieldConfirmation[]> {return ledger.listOverviewFieldConfirmations(this.db, id);}
  resetKeyExists(key: string): Promise<boolean> {return ledger.resetKeyExists(this.db, key);}
  undoForKey(key: string): Promise<string | null> {return ledger.undoForKey(this.db, key);}
  resetForKey(key: string): Promise<string | null> {return ledger.resetForKey(this.db, key);}
  undoKeyExists(key: string): Promise<boolean> {return ledger.undoKeyExists(this.db, key);}
  batchIsActive(id: string): Promise<boolean> {return ledger.isBatchActive(this.db, id);}
  previousSnapshot(id: string): Promise<string | null> {return ledger.previousSnapshot(this.db, id);}
  previousState(id: string): Promise<string> {return ledger.previousState(this.db, id);}
  distinctActiveFields(id: string): Promise<bigint> {return ledger.activeCount(this.db, id, 'DistinctFields');}
  activeConfirmations(id: string): Promise<bigint> {return ledger.activeCount(this.db, id, 'Confirmations');}
  hasHumanEdit(id: string): Promise<boolean> {return ledger.hasHuman(this.db, id);}
}
export class ConfirmationJournal {
  constructor(private readonly transaction: Connection) {}
  facts(): ConfirmationFacts {return new ConfirmationFacts(this.transaction);}
  appendBatch(row: ledger.BatchInsert): Promise<void> {return ledger.appendBatch(this.transaction, row);}
  appendField(row: ledger.FieldInsert): Promise<void> {return ledger.appendField(this.transaction, row);}
  appendUndo(id: string, batch: string, key: string): Promise<void> {return ledger.appendUndo(this.transaction, id, batch, key);}
  appendReset(id: string, field: string, key: string): Promise<void> {return ledger.appendReset(this.transaction, id, field, key);}
  setReviewState(candidate: string, state: string): Promise<void> {return ledger.setReviewState(this.transaction, candidate, state);}
}
