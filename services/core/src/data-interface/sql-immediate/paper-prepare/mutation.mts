import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Database} from '../../database.mts';
import {StaticPaperContextReader,type PaperContextReader} from '../../../agent/reading-context.mts';
import * as readingSubmission from '../../../agent/reading-submission.mts';
import {Flow} from '../../../ai/structured-resource-validation.mts';
import {SqlImmediateFailure} from '../types.mts';
import type {SqlImmediateReceipt} from '../types.mts';
import {executeSql} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {SourcePause} from '../writing-source.mts';
import {identity, checkEpoch, mapError, staticFailure, replayWithReader} from '../paper-prepare.mts';
import type {PaperPrepareIntent, PaperPrepareSource} from '../paper-prepare.mts';
export async function preparePaperWithReceipt(database: Database, command: PaperPrepareIntent, source: PaperPrepareSource): Promise<readonly [SubmissionRecord, SqlImmediateReceipt]> {
  return preparePaperWithReader(database, command, source).catch(staticFailure);
}
export async function preparePaperWithReader(database: Database, command: PaperPrepareIntent, source: PaperPrepareSource,
  reader?: PaperContextReader): Promise<readonly [SubmissionRecord, SqlImmediateReceipt]> {
  let id; try {id = identity(command);} catch (cause) {throw Flow.original(cause);}
  let result: SubmissionRecord | undefined; const pause = SourcePause.paper(command.operation(), 'paper-prepare-source-pause');
  const executed = executeSql(database, command.operation(), async (tx, fence) => {
    checkEpoch(command, fence); await receipts.checkState(tx, command.operation(), fence, 'paper-prepare'); await receipts.checkCrossKind(tx, command.operation(), fence, 'paper-prepare');
    const receipt = await receipts.lookup(tx, id, fence, 'paper-prepare');
    let selected = reader; if (selected === undefined) {const source_ = source.store.paperReadingSource(); if (source_ !== null) selected = new StaticPaperContextReader(source_);}
    if (!selected) throw mapError(command, fence, new readingSubmission.Error('Unavailable'));
    const saved = await replayWithReader(selected, pause, tx, command, fence, receipt ?? null);
    if (saved) {result = saved; return receipt!;}
    result = await pause.capture(readingSubmission.materializeWithReader(tx, source.store, command.request, source.model, selected)
      .catch((flow:unknown) => {if (!(flow instanceof Flow)) throw flow; throw flow.mapError((error:unknown) => mapError(command, fence, error));}), fence);
    return receipts.insert(tx, id, fence);
  });
  return pause.finish(executed.then(receipt => {if (!result) throw new SqlImmediateFailure('Domain', new CatalogError('Corrupt')); return [result, receipt] as const;}));
}
