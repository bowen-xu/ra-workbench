// Original agent/paper_migration.rs, c54f796: idempotently replay durable legacy messages, never infer.
// The wire of one command of the frozen table (plan 5.18, third step, fifth item). The reading history
// it replayed into Agent sessions is the package's own legacy record, and each session it wrote
// carried a row of the package's scope table: neither is Core's to move. No caller of this command
// remains. It keeps its name, request, response and declared errors and answers that no one can run
// it; the legacy tables stay as they are, readable by their owner.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RenameCommandError} from './catalog-commands.mts';
import type {AppStore} from '../storage/index.mts';
import type {SqliteConversationCatalog} from './repository/catalog.mts';
import type {AgentSessionService} from './service.mts';
export class Error extends globalThis.Error {
  constructor(readonly kind: 'InvalidInput' | 'Unavailable' | 'Conflict' | 'Corrupt' | 'Mutation', readonly mutation: RenameCommandError | null = null) {super(kind); this.name = 'PaperMigrationError';}
  toJSON(): JsonValue {return this.kind === 'Mutation' ? this.mutation!.toJSON() : this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);}
}
export const ErrorSerde = defineSerde<Error>({kind: 'custom', read() {throw new globalThis.Error('paper migration error is serialize-only');}, write(value) {return (value as Error).toJSON();}});
export interface Request {paperId: string}
export const RequestSerde = defineSerde<Request>({kind: 'struct', denyUnknown: true, fields: {paperId: {shape: {kind: 'string'}}}});
export interface Response {schemaVersion: number; migratedCount: number; skippedCount: number}
export const ResponseSerde = defineSerde<Response>({kind: 'struct', denyUnknown: false, fields: {schemaVersion: {shape: {kind: 'u8'}}, migratedCount: {shape: {kind: 'u32'}}, skippedCount: {shape: {kind: 'u32'}}}});
/** No one can run this command; nothing is read or changed. */
const retired = (): never => {throw new Error('Unavailable');};
export async function agentMigratePaperReadingHistory(_store: AppStore, _catalog: SqliteConversationCatalog, _sessions: AgentSessionService, _request: Request): Promise<Response> {return retired();}
