// Original note_submission/native_trace.rs, c54f796: short capture, guard-free Native wait, original transaction consume.
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import type {NoteContextRequest} from '../../notes/agent-context.mts';
import {PreparedTrace, captureNoteTraceIn, consumePreparedTraceIn} from '../../runtime-plugins/literature-trace/data.mts';
import {RetrievalSelection} from '../retrieval-context.mts';
import {Error, readTransaction, type SelectedRequest} from '../note-submission.mts';
import {Selection, SourceReceipt, materializeContexts} from './source.mts';
import * as diagnostic from './native-diagnostic.mts';
export class PreparedNativeTrace {
  constructor(readonly data: PreparedTrace, readonly decision: TraceDecision, readonly receipt: SourceReceipt, readonly packageKey: string, readonly instanceId: string, readonly nativeRequestId: string) {}
  async consumeIn(tx: Connection): Promise<ContextText> {try {return await consumePreparedTraceIn(tx, this.data, this.decision);} catch (cause) {const error = diagnostic.consumption(this.receipt, this.packageKey, cause); if (error.kind === 'Native') {error.diagnostic!.instanceId = this.instanceId; error.diagnostic!.nativeRequestId = this.nativeRequestId;} throw error;}}
}
export async function prepare(store: AppStore, request: SelectedRequest, receipt: SourceReceipt): Promise<PreparedNativeTrace | null> {
  const binding = store.nativeNoteTrace(); if (binding === null || request.retrieval === null || request.context.kind !== 'page') return null;
  const key = binding.packageKey, page = structuredClone(request.context.request as NoteContextRequest), retrieval = new RetrievalSelection(request.retrieval.traceId, request.retrieval.query), userInput = structuredClone(request.userInput);
  // Preserve context/source validation priority even when package acceptance fails later.
  await readTransaction(store, async tx => {await SourceReceipt.checkBinding(receipt, tx); await materializeContexts(tx, Selection.Page(page), userInput); try {retrieval.validate();} catch {throw new Error('InvalidInput');}});
  let resources; try {resources = await binding.service.accept(key);} catch (cause) {throw diagnostic.host(receipt, key, cause);}
  const data = await readTransaction(store, async tx => {await SourceReceipt.checkBinding(receipt, tx); await materializeContexts(tx, Selection.Page(page), userInput); try {retrieval.validate();} catch {throw new Error('InvalidInput');} try {return await captureNoteTraceIn(tx, resources, retrieval, receipt.resource.id());} catch (cause) {throw diagnostic.consumption(receipt, key, cause);}});
  // readTransaction returned only after COMMIT and releasing every database guard.
  let input; try {input = data.noteInput();} catch (cause) {throw diagnostic.consumption(receipt, key, cause);}
  let decision; try {decision = await binding.service.decide(key, input);} catch (cause) {throw diagnostic.host(receipt, key, cause);}
  return new PreparedNativeTrace(data, decision.decision, receipt, key, decision.instanceId, decision.requestId);
}
