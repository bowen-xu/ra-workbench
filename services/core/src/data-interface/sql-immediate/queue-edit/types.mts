import {rustTrim} from '../../value-functions.mts';
import {createHash} from 'node:crypto';
import {encodeCanonicalJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import type {UserInput} from '@research-assistant/agent-api';
import type {ConversationBinding} from '@research-assistant/agent-core/conversation';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {InputQueue, QueueEdit} from '@research-assistant/agent-core/input-queue';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from '../types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from '../types.mts';
export const QUEUE_EDIT_FAMILY = 'agent.input_queue.edit';
export type QueueEditScope = {readonly kind: 'context'} | {readonly kind: 'manuscript'; readonly manuscriptId: string}
  | {readonly kind: 'paper'; readonly paperId: string} | {readonly kind: 'note' | 'readingNote'; readonly resourceId: string};
/** Original tagged enum, including deny_unknown_fields on every variant. */
export const QueueEditScopeSerde = defineSerde<QueueEditScope>({kind: 'enum', tag: 'kind', denyUnknown: true, variants: [
  {name: 'context', unit: true, shape: {kind: 'unit'}},
  {name: 'manuscript', shape: {kind: 'struct', denyUnknown: true, fields: {manuscriptId: {shape: {kind: 'uuid'}}}}},
  {name: 'paper', shape: {kind: 'struct', denyUnknown: true, fields: {paperId: {shape: {kind: 'string'}}}}},
  {name: 'note', shape: {kind: 'struct', denyUnknown: true, fields: {resourceId: {shape: {kind: 'uuid'}}}}},
  {name: 'readingNote', shape: {kind: 'struct', denyUnknown: true, fields: {resourceId: {shape: {kind: 'uuid'}}}}},
]});
function userValues(inputs: readonly UserInput[]): JsonValue[] {return inputs.map(input => writeShape(UserInputSerde.shape, input));}
export function wireEdit(edit: QueueEdit): JsonValue | undefined {
  let value: Record<string, JsonValue>;
  switch (edit.kind) {
    case 'add': value = {type: 'add', inputId: edit.input.id, text: edit.input.text, userInput: userValues(edit.input.userInput)}; break;
    case 'restore': value = {type: 'restore', inputId: edit.input.id, sourceInputId: edit.sourceId, index: BigInt(edit.index), text: edit.input.text, userInput: userValues(edit.input.userInput)}; break;
    case 'update': value = {type: 'update', inputId: edit.id, text: edit.text, userInput: userValues(edit.userInput)}; break;
    case 'remove': value = {type: 'remove', inputId: edit.id}; break;
    case 'reorder': value = {type: 'reorder', inputIds: edit.ids}; break;
    case 'pause': value = {type: 'pause'}; break;
    case 'resume': value = {type: 'resume'}; break;
    case 'pauseInput': value = {type: 'pauseInput', inputId: edit.id}; break;
    case 'resumeInput': value = {type: 'resumeInput', inputId: edit.id}; break;
    case 'prepare': case 'release': case 'admitted': return undefined;
  }
  // json! constructs a serde_json::Value map; the frozen outer intent is a struct.
  return decodeJsonValue(encodeCanonicalJsonValue(value));
}
export class QueueEditIntent {
  constructor(readonly conversationId: string, readonly requestId: string, readonly expectedRevision: bigint,
    readonly expectedEpoch: string | null, readonly scope: QueueEditScope, readonly edit: QueueEdit) {}
  clone(): QueueEditIntent {return new QueueEditIntent(this.conversationId, this.requestId, this.expectedRevision,
    this.expectedEpoch, structuredClone(this.scope), structuredClone(this.edit));}
  /** The resource of the scope, whichever kind states it; none for the scope of a conversation without a resource. */
  resource(): string {const scope = this.scope; return scope.kind === 'manuscript' ? scope.manuscriptId : scope.kind === 'paper' ? scope.paperId : scope.kind === 'context' ? '' : scope.resourceId;}
  identity(): ReceiptIdentity {
    const nil = '00000000-0000-0000-0000-000000000000';
    const invalidScope = this.scope.kind === 'manuscript' ? this.scope.manuscriptId === nil
      : this.scope.kind === 'note' || this.scope.kind === 'readingNote' ? this.scope.resourceId === nil
      : this.scope.kind === 'paper' ? !rustTrim(this.scope.paperId) || Buffer.byteLength(this.scope.paperId) > 256 || this.scope.paperId.includes('\0') : false;
    let edit: JsonValue | undefined;
    try {edit = wireEdit(this.edit);}
    catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.requestId, undefined, 'validate', 'queue_edit_encoding_failed'));}
    if (this.conversationId === nil || this.requestId === nil || this.expectedEpoch === nil || this.expectedRevision < 0n
      || this.expectedRevision >= 9007199254740991n || invalidScope || edit === undefined) {
      throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.requestId, undefined, 'validate', 'invalid_queue_edit_identity'));
    }
    let bytes: Uint8Array;
    try {bytes = fingerprintSerde.encode([QUEUE_EDIT_FAMILY, 1, this]);}
    catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.requestId, undefined, 'validate', 'queue_edit_encoding_failed'));}
    return {operationId: this.requestId, kind: QUEUE_EDIT_FAMILY, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
  lowered(): QueueEdit {
    if (this.edit.kind !== 'add') return structuredClone(this.edit);
    const scope = this.scope;
    const origin: ConversationBinding | null = scope.kind === 'context' ? null : scope.kind === 'manuscript' ? {kind: 'manuscript', resourceId: scope.manuscriptId}
      : scope.kind === 'paper' ? {kind: 'paper', resourceId: scope.paperId} : {kind: scope.kind, resourceId: scope.resourceId};
    return {...this.edit, input: {...this.edit.input, origin}};
  }
}
/** Original manual Serialize implementation; ordinary Value edit maps retain their own ordering. */
export const QueueEditIntentSerde = defineSerde<QueueEditIntent>({kind: 'transform', shape: {kind: 'struct', denyUnknown: false, fields: {
  conversationId: {shape: {kind: 'uuid'}}, requestId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'u64'}},
  expectedEpoch: {shape: {kind: 'option', item: {kind: 'uuid'}}, skipNone: true},
  scope: {shape: QueueEditScopeSerde.shape}, edit: {shape: {kind: 'json'}},
}}, encode(value) {
  if (!(value instanceof QueueEditIntent)) throw new TypeError('queue edit intent required');
  return {conversationId: value.conversationId, requestId: value.requestId, expectedRevision: value.expectedRevision,
    expectedEpoch: value.expectedEpoch, scope: value.scope, edit: wireEdit(value.edit) ?? null};
}, decode() {throw new Error('queue edit intent is serialize-only');}});
const fingerprintSerde = defineSerde<readonly [string, number, QueueEditIntent]>({kind: 'tuple', items: [
  {kind: 'string'}, {kind: 'u32'}, {kind: 'ref', resolve: () => QueueEditIntentSerde.shape},
]});
export type QueueEditOutcome = {readonly kind: 'committed'; readonly queue: InputQueue; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'legacyReplay'; readonly queue: InputQueue};
export function intoQueue(outcome: QueueEditOutcome): InputQueue {return outcome.queue;}
export type QueueEditStatus = {readonly kind: 'committed'; readonly queue: InputQueue; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'deleted'; readonly receipt: SqlImmediateReceipt; readonly detail: SqlImmediateDiagnostic}
  | {readonly kind: 'notFound'} | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export class QueueEditFailure extends Error {
  constructor(readonly kind: 'Domain' | 'Storage', readonly original: unknown) {super(String(original), {cause: original}); this.name = 'QueueEditFailure';}
}
