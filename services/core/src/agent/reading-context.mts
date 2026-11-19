// Original agent/reading_context.rs, c54f796: immutable snapshot port for original paper SQL consumers.
import type {PaperContextError, PaperContextPreview, PaperContextRequest} from '../ai/paper-reading-contracts.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import {Flow} from '../ai/structured-resource-validation/flow.mts';
import {PaperContextErrorSerde} from '../ai/paper-reading-contracts.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {SqlImmediateReceipt} from '../data-interface/sql-immediate/types.mts';
import type {ObservedSubmission} from './repository/submissions.mts';
import type {SubmissionImageReference, ContextText} from '@research-assistant/agent-core/submission';
import type {PreviewCapture} from '../runtime-plugins/literature-context/preview.mts';
import type {PreparedTrace} from '../runtime-plugins/literature-trace/data.mts';
import {consumeIn, RetrievalScope, type RetrievalTraceSource, type RetrievalSelection} from './retrieval-context.mts';
export type ReadingNeed = {kind: 'resources'} | {kind: 'preview'; capture: PreviewCapture} | {kind: 'traceResources'} | {kind: 'trace'; prepared: PreparedTrace};
export interface ReplayObservation {receipt: SqlImmediateReceipt; submission: ObservedSubmission; scope: readonly [string, string, string, string] | null; grants: boolean; images: readonly SubmissionImageReference[]}
export type ReadingResult<T> = Promise<T>;
/** Missing Native decisions throw the unique Flow::Need, releasing the current transaction before host wait. */
export abstract class PaperContextReader {
  async observeReplay(_observation: ReplayObservation): ReadingResult<void> {}
  abstract preview(db: Connection, request: PaperContextRequest): ReadingResult<PaperContextPreview>;
  abstract retrieval(tx: Connection, source: RetrievalTraceSource | null, selection: RetrievalSelection, paper: string, snapshot: string): ReadingResult<ContextText>;
}
/** Node thrown-value guard consumes the unique SDK enum. */
export function isPaperContextError(value:unknown):value is PaperContextError{if(typeof value!=='string')return false;try{return PaperContextErrorSerde.decode(encodeJsonValue(value))===value;}catch{return false;}}
/** Original trait implementation forwards the already selected static PaperReadingSource. */
export class StaticPaperContextReader extends PaperContextReader {
  constructor(readonly source: PaperReadingSource) {super();}
  override async preview(db: Connection, request: PaperContextRequest): ReadingResult<PaperContextPreview> {try {return await this.source.preview(db, request);} catch (cause) {if(!isPaperContextError(cause))throw cause;throw Flow.original(cause);}}
  override async retrieval(tx: Connection, source: RetrievalTraceSource | null, selection: RetrievalSelection, paper: string, snapshot: string): ReadingResult<ContextText> {if (source === null) throw Flow.original('unavailable'); try {return await consumeIn(source, tx, selection, RetrievalScope.Paper(paper, snapshot));} catch {throw Flow.original('conflict');}}
}
