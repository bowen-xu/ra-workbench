// Original note_submission/native_diagnostic.rs, c54f796: safe source/data causes bound to the exact receipt.
import {defineSerde, type Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {TraceDataError} from '../../runtime-plugins/literature-trace/data.mts';
import {NativeHostError} from '../../runtime-plugins/native/diagnostics.mts';
import type {NativeTerminationDiagnostic} from '../../runtime-plugins/native/diagnostics.mts';
import {NativeTerminationDiagnosticSerde} from '../../runtime-plugins/native/diagnostics.wire.mts';
import type {SourceReceipt} from './source.mts';
import {Error} from '../note-submission.mts';
export interface NativeDiagnostic {packageKey: string | null; instanceId: string | null; nativeRequestId: string | null; exitCode: number | null; signal: number | null; cleanupError: string | null; terminationError: NativeTerminationDiagnostic | null; resourceId: string | null; resourceVersion: number | null; phase: string | null; safeCause: string | null; sqliteCode: string | null; sqliteExtendedCode: number | null}
export class NativeDiagnostic extends globalThis.Error {
  readonly conversationId: string; readonly requestId: string; readonly pageId: string; pluginId = 'literature_library';
  constructor(receipt: SourceReceipt, key: string, readonly code: string, message: string) {super(message); this.name = 'NoteSubmissionNativeDiagnostic'; this.conversationId = receipt.conversationId; this.requestId = receipt.requestId; this.pageId = receipt.resource.id(); Object.assign(this, {packageKey: key, instanceId: null, nativeRequestId: null, exitCode: null, signal: null, cleanupError: null, terminationError: null, resourceId: null, resourceVersion: null, phase: null, safeCause: null, sqliteCode: null, sqliteExtendedCode: null});}
  override toString(): string {return `${this.code}: ${this.message} (conversationId=${this.conversationId}; requestId=${this.requestId}; pageId=${this.pageId})`;}
  toJSON(): JsonValue {return decodeJsonValue(NativeDiagnosticSerde.encode(this));}
}
const string: Shape = {kind: 'string'}, option = (item: Shape) => ({shape: {kind: 'option', item} as Shape, skipNone: true});
export const NativeDiagnosticSerde = defineSerde<NativeDiagnostic>({kind: 'struct', denyUnknown: false, fields: {code: {shape: string}, message: {shape: string}, conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, pageId: {shape: {kind: 'uuid'}}, pluginId: {shape: string}, packageKey: option(string), instanceId: option(string), nativeRequestId: option(string), exitCode: option({kind: 'i32'}), signal: option({kind: 'i32'}), cleanupError: option(string), terminationError: option(NativeTerminationDiagnosticSerde.shape), resourceId: option(string), resourceVersion: option({kind: 'u32'}), phase: option(string), safeCause: option(string), sqliteCode: option(string), sqliteExtendedCode: option({kind: 'i32'})}});
export function host(receipt: SourceReceipt, key: string, cause: unknown): Error {if (!(cause instanceof NativeHostError)) throw cause;
  const diagnostic = new NativeDiagnostic(receipt, key, cause.code, cause.message); diagnostic.pluginId = cause.pluginId; diagnostic.packageKey = cause.packageKey ?? diagnostic.packageKey; diagnostic.instanceId = cause.instanceId; diagnostic.nativeRequestId = cause.requestId; diagnostic.exitCode = cause.exitCode; diagnostic.signal = cause.signal; diagnostic.cleanupError = cause.cleanupError; diagnostic.terminationError = cause.terminationError; return new Error('Native', diagnostic);
}
function data(receipt: SourceReceipt, key: string, cause: PluginDataError): Error {
  const diagnostic = new NativeDiagnostic(receipt, key, cause.code, cause.message); diagnostic.packageKey = cause.packageKey; diagnostic.resourceId = cause.resourceId; diagnostic.resourceVersion = cause.resourceVersion; diagnostic.phase = cause.phase; diagnostic.safeCause = cause.safeCause; diagnostic.sqliteCode = cause.sqliteCode; diagnostic.sqliteExtendedCode = cause.sqliteExtendedCode; return new Error('Native', diagnostic);
}
export function consumption(receipt: SourceReceipt, key: string, cause: unknown): Error {if (!(cause instanceof TraceDataError)) throw cause;
  switch (cause.kind) {case 'Data': return data(receipt, key, cause.original as PluginDataError); case 'Rejected': return new Error('Conflict'); case 'InvalidSource': return new Error('InvalidInput'); case 'InvalidObservation': return new Error('Native', new NativeDiagnostic(receipt, key, 'plugin_data_result_invalid', '检索上下文的数据形状与已接受契约不符；本次未提交。')); case 'InvalidDecision': return new Error('Native', new NativeDiagnostic(receipt, key, 'plugin_host_protocol_invalid', '文献宿主的检索决定与固定契约不符；本次未提交。'));}
}
