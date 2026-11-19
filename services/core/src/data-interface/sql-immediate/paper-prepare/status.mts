import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Database} from '../../database.mts';
import {StaticPaperContextReader,type PaperContextReader} from '../../../agent/reading-context.mts';
import type {PaperReadingSource} from '../../../ai/paper-reading-source.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import type {SqlImmediateReceipt} from '../types.mts';
import {unmanaged} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {SourcePause} from '../writing-source.mts';
import {identity, checkEpoch, corrupt, staticFailure, replayWithReader} from '../paper-prepare.mts';
import type {PaperPrepareIntent, PaperPrepareStatus} from '../paper-prepare.mts';
export async function paperPrepareStatus(database: Database, command: PaperPrepareIntent, source: PaperReadingSource): Promise<PaperPrepareStatus> {
  return paperPrepareStatusWithReader(database, command, new StaticPaperContextReader(source)).catch(staticFailure);
}
export async function paperPrepareStatusWithReader(database: Database, command: PaperPrepareIntent, reader: PaperContextReader): Promise<PaperPrepareStatus> {
  const pause = SourcePause.paper(command.operation(), 'paper-prepare-status-pause');
  return pause.finish((async () => {
    const id = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.operation());
    return owner.inspectionGuard(async snapshot => database.raw.run(async db => {
      let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized}; checkEpoch(command, fence);
      const uncertain = (cause: string): PaperPrepareStatus => ({kind: 'unconfirmed', detail: diagnostic(command.operation(), fence, 'paper-prepare-status', cause)});
      if (db.inTransaction) return uncertain('sql_transaction_open');
      fence = await receipts.statusFence(db, command.operation(), fence, snapshot.accepted.position);
      await receipts.checkCrossKind(db, command.operation(), fence, 'paper-prepare-status');
      const receipt = await receipts.lookup(db, id, fence, 'paper-prepare-status');
      if (receipt) {
        const record = await replayWithReader(reader, pause, db, command, fence, receipt ?? null);
        if (!record) throw corrupt(command, fence, 'paper_prepare_record_missing');
        return {kind: 'committed', record, receipt};
      }
      return uncertain('paper_prepare_worker_unconfirmed');
    }));
  })());
}
export async function replayPaperPrepareWithReceipt(database: Database, command: PaperPrepareIntent, source: PaperReadingSource): Promise<readonly [SubmissionRecord, SqlImmediateReceipt] | null> {
  return replayPaperPrepareWithReader(database, command, new StaticPaperContextReader(source)).catch(staticFailure);
}
export async function replayPaperPrepareWithReader(database: Database, command: PaperPrepareIntent, reader: PaperContextReader): Promise<readonly [SubmissionRecord, SqlImmediateReceipt] | null> {
  const pause = SourcePause.paper(command.operation(), 'paper-prepare-replay-pause');
  return pause.finish((async () => {
    const id = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.operation());
    return owner.materializeGuard(async guard => database.raw.run(async db => {
      const fence = guard.fence(); checkEpoch(command, fence);
      if (db.inTransaction) {guard.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(command.operation(), fence, 'paper-prepare-replay', 'sql_transaction_already_open'));}
      try {
        await receipts.checkState(db, command.operation(), fence, 'paper-prepare-replay'); await receipts.checkCrossKind(db, command.operation(), fence, 'paper-prepare-replay');
        const receipt = await receipts.lookup(db, id, fence, 'paper-prepare-replay');
        const record = await replayWithReader(reader, pause, db, command, fence, receipt ?? null); return record ? [record, receipt!] as const : null;
      } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') guard.block(); throw cause;}
    }));
  })());
}
