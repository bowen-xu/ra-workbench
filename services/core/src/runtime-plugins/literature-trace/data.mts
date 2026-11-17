// Original literature_trace/data.rs. Caller keeps binding, admission, transaction and settlement.
import {inspect, isDeepStrictEqual} from 'node:util';
import {retrievalContext, type ContextText} from '@research-assistant/agent-api';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {DataField, DataAccess, DataRows} from '@research-assistant/workbench-backend-sdk/data';
import {ORIGINAL_MARK_SENT, type RetrievalTraceRow, type TraceRejection} from '@research-assistant/workbench-backend-sdk/retrieval-trace';
import type {SnapshotInput, TraceDecision} from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import type {PaperRetrievalInputV1} from '@research-assistant/workbench-backend-sdk/paper-retrieval';
import type {RetrievalSelection} from '../../agent/retrieval-context.mts';
import {PreparedDataRead, PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
const text = (nullable: boolean): DataField => ({dataType: 'text', nullable});
export class TraceResources {
  private constructor(readonly read: AcceptedDataResource, readonly expire: AcceptedDataResource, readonly markSent: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<TraceResources> {
    const load = (name: string, sha256: string, access: DataAccess, columns: DataField[]) => AcceptedDataResource.load(catalog, package_, 'literature_library', `data/trace-${name}.v1.sql`, {id: `literature.retrieval.trace-${name}`, version: 1, sha256, access, parameters: [text(false)], columns});
    return new TraceResources(await load('read', '3dc4391e2def0bbaf1318012d8e66ba6a1007e680f12d961d82f9cb8402da016', 'read', [text(true), text(false), text(false), text(false), text(false), {dataType: 'integer', nullable: false}]),
      await load('expire', 'f9558d513ed49347de972312fd1562453b39d46397ec20c96578c67dd0173424', 'write', []), await load('mark-sent', 'bf5ab9a69362afebd1eb5c27669d2fdbcca17acf7b2f21c6abfc06dc5fb672b4', 'write', []));
  }
}
export class TraceDataError extends Error {
  constructor(readonly kind: 'Data' | 'InvalidObservation' | 'InvalidDecision' | 'InvalidSource' | 'Rejected', readonly original?: PluginDataError | TraceRejection) {
    super(kind === 'Data' ? String(original) : kind === 'InvalidObservation' ? 'retrieval trace observation has an incompatible shape' : kind === 'InvalidDecision' ? 'retrieval trace decision has an incompatible postcondition' : kind === 'InvalidSource' ? 'retrieval selection is invalid' : 'retrieval trace is unavailable or no longer matches its scope'); this.name = 'TraceDataError';
  }
}
type TraceScope = {kind: 'notePage'; pageId: string} | {kind: 'paper'; paperId: string; snapshotId: string};
export class PreparedTrace {
  constructor(readonly read: PreparedDataRead, readonly resources: TraceResources, readonly selection: RetrievalSelection, readonly scope: TraceScope, readonly row: RetrievalTraceRow | null) {}
  [inspect.custom](): string {return 'PreparedTrace { .. }';}
  noteInput(): SnapshotInput {if (this.scope.kind !== 'notePage') throw new TraceDataError('InvalidObservation'); return {query: this.selection.query, row: structuredClone(this.row)};}
  paperInput(): PaperRetrievalInputV1 {if (this.scope.kind !== 'paper') throw new TraceDataError('InvalidObservation'); return {paperId: this.scope.paperId, query: this.selection.query, row: structuredClone(this.row)};}
  matchesPaper(paper: string, snapshot: string, selection: RetrievalSelection): boolean {return this.scope.kind === 'paper' && this.scope.paperId === paper && this.scope.snapshotId === snapshot && this.selection.traceId === selection.traceId && this.selection.query === selection.query;}
}
export const captureNoteTraceIn = (tx: Connection, resources: TraceResources, selection: RetrievalSelection, pageId: string) => captureTraceIn(tx, resources, selection, {kind: 'notePage', pageId});
export const capturePaperTraceIn = (tx: Connection, resources: TraceResources, selection: RetrievalSelection, paperId: string, snapshotId: string) => captureTraceIn(tx, resources, selection, {kind: 'paper', paperId, snapshotId});
async function captureTraceIn(tx: Connection, resources: TraceResources, selection: RetrievalSelection, scope: TraceScope): Promise<PreparedTrace> {
  let read: PreparedDataRead; try {read = await PreparedDataRead.capture(tx, resources.read.clone(), call(resources.read, selection.traceId));} catch (cause) {throw new TraceDataError('Data', cause as PluginDataError);}
  return new PreparedTrace(read, resources, structuredClone(selection), scope, decodeRow(read.rows()));
}
export async function consumePreparedTraceIn(tx: Connection, prepared: PreparedTrace, decision: TraceDecision): Promise<ContextText> {
  try {
    const checked = await prepared.read.recheckIn(tx);
    if (decision.status === 'rejected') {
      if (decision.reason === 'expired') await checked.execute(prepared.resources.expire, call(prepared.resources.expire, prepared.selection.traceId));
      throw new TraceDataError('Rejected', decision.reason);
    }
    if (!isDeepStrictEqual(decision.markSent, ORIGINAL_MARK_SENT) || prepared.row === null) throw new TraceDataError('InvalidDecision');
    const selection = prepared.selection, scope = prepared.scope;
    const resource = scope.kind === 'notePage' ? scope.pageId : scope.paperId;
    const anchor = scope.kind === 'notePage' ? {pageId: scope.pageId, traceId: selection.traceId, query: selection.query} : {paperId: scope.paperId, snapshotId: scope.snapshotId, traceId: selection.traceId, query: selection.query};
    let source: ContextText;
    // Factory validation precedes the mark-sent mutation.
    try {source = retrievalContext(selection.traceId, resource, `trace:${selection.traceId}`, selection.query, prepared.row.contextText, new TextDecoder().decode(encodeJsonValue(anchor)));} catch {throw new TraceDataError('InvalidSource');}
    if (await checked.execute(prepared.resources.markSent, call(prepared.resources.markSent, selection.traceId)) !== decision.markSent.expectedRows) throw new TraceDataError('Rejected', decision.markSent.onMismatch);
    return source;
  } catch (cause) {if (cause instanceof PluginDataError) throw new TraceDataError('Data', cause); throw cause;}
}
const call = (resource: AcceptedDataResource, traceId: string) => ({id: resource.grant().id, version: resource.grant().version, arguments: [{kind: 'text' as const, value: traceId}]});
function decodeRow(rows: DataRows): RetrievalTraceRow | null {
  if (rows.rows.length === 0) return null; if (rows.rows.length !== 1) throw new TraceDataError('InvalidObservation');
  const row = rows.rows[0]!;
  if (row.length !== 6 || !['null', 'text'].includes(row[0]?.kind ?? '') || row[1]?.kind !== 'text' || row[2]?.kind !== 'text' || row[3]?.kind !== 'text' || row[4]?.kind !== 'text' || row[5]?.kind !== 'integer') throw new TraceDataError('InvalidObservation');
  return {paperId: row[0]?.kind === 'text' ? row[0].value : null, querySha256: row[1].value, status: row[2].value, contextText: row[3].value, contextSha256: row[4].value, expired: row[5].value !== 0n};
}
