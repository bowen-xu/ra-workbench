// Original agent/reading_sources.rs, c54f796: read-only restoration from the frozen turn snapshot.
// The wire of one command of the frozen table (plan 5.18, third step, fifth item). The sources of
// a turn of a session of a kind a package provides are the package's to restore: the snapshot a
// submission was saved under is its record. Core has no caller of this command, and reading the
// scope table and the item it named was reading the package's tables. The command keeps its
// name, request, response and declared errors and answers that no one can run it; it reads and
// changes nothing.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type * as agentPreview from '../ai/paper-context/agent-preview.mts';
import {SourceLocationSerde} from '../ai/paper-reading-contracts.wire.mts';
import type {AppStore} from '../storage/index.mts';
export interface Request {conversationId: string; paperId: string; turnId: string}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}}});
const MESSAGES = {InvalidInput: 'invalid paper source request', Unbound: 'paper turn is not bound to this paper', NotFound: 'paper turn source snapshot was not found', Conflict: 'paper turn source snapshot changed', Unavailable: 'paper turn sources are unavailable'} as const;
export class Error extends globalThis.Error {constructor(readonly kind: keyof typeof MESSAGES) {super(MESSAGES[kind]); this.name = 'ReadingSourcesError';} toJSON(): string {return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}}
export const ErrorSerde = defineSerde<Error>({kind: 'transform', shape: {kind: 'enum', variants: Object.keys(MESSAGES).map(name => ({name: name.slice(0, 1).toLowerCase() + name.slice(1), shape: {kind: 'unit'}, unit: true}))}, decode: value => new Error((String(value).slice(0, 1).toUpperCase() + String(value).slice(1)) as keyof typeof MESSAGES), encode: value => (value as Error).toJSON()});
export interface Response {schemaVersion: number; conversationId: string; paperId: string; turnId: string; sources: agentPreview.SourceLocation[]; retrievalTraceId: string | null}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, turnId: {shape: {kind: 'uuid'}}, sources: {shape: {kind: 'array', item: SourceLocationSerde.shape}}, retrievalTraceId: {shape: {kind: 'option', item: {kind: 'string'}}}}});
/** No one can run this command; nothing is read or changed. */
const retired = (): never => {throw new Error('Unavailable').toJSON();};
export async function agentReadPaperTurnSources(_store: AppStore, _request: Request): Promise<Response> {return retired();}
export async function read(_store: AppStore, _request: Request): Promise<Response> {return retired();}
