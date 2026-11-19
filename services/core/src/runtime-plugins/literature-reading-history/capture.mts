// Original reading_history/capture.rs. Preserve column and next-row conversion order on the same Core connection.
import type {ReadingHistoryInputV1 as Input, ReadingHistoryRequestV1 as Request} from '@research-assistant/workbench-backend-sdk/reading-history';
import {PaperAiReadingMessageSerde, type PaperAiReadingMessage, type PaperAiReadingTurn} from '@research-assistant/workbench-backend-sdk/reading-history/contracts';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {AiError} from '../../ai/error.mts';
import {text, optionalText, integer, optionalInteger, boolean, type SqlRow} from '../../ai/sql-values.mts';
import {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import type {Connection} from '../../storage/connection.mts';
import {ai as sourceFailure, sql as sqlFailure} from '../literature-context/failure.mts';
import type {ReadingHistoryResources} from './resources.mts';
const MessagesSerde = defineSerde<readonly PaperAiReadingMessage[]>({kind: 'array', item: PaperAiReadingMessageSerde.shape});
export async function capture(db: Connection, resources: ReadingHistoryResources, request: Request): Promise<Input> {
  switch (request.kind) {
    case 'list': {
      try {return {kind: 'list', rows: await rows(db, resources.sessionList, [request.paperId], false, async row => {const id = text(row, '0'), summary = await resources.preparation.captureSessionSummary(db, id); if (summary === null) throw sourceFailure(new AiError('InvalidInput', '找不到 AI 阅读会话')); return summary;})};}
      catch (cause) {if (cause instanceof BoundaryFailure) throw cause; throw sqlFailure(cause instanceof AiError && cause.kind === 'Database' ? cause.databaseError : cause, 'source-read');}
    }
    case 'session': {const summary = await resources.preparation.captureSessionSummary(db, request.sessionId); let values: PaperAiReadingTurn[] = []; if (summary !== null) {try {values = await turns(db, resources.sessionTurns, request.sessionId);} catch (cause) {if (!(cause instanceof AiError)) throw cause; throw sourceFailure(cause);}} return {kind: 'session', summary, turns: values};}
    case 'debug': {
      try {const values = await rows(db, resources.turnDebug, [request.turnId], true, row => {const rawRequestJson = optionalText(row, '1'), rawResponseJson = optionalText(row, '2'); return {turnId: text(row, '0'), rawRequestJson, rawResponseJson};}); return {kind: 'debugRecord', row: values[0] ?? null};}
      catch (cause) {throw sqlFailure(cause instanceof AiError && cause.kind === 'Database' ? cause.databaseError : cause, 'source-read');}
    }
    case 'archive': return {kind: 'archive', sessionId: request.sessionId};
    case 'bootstrap': throw sourceFailure(new AiError('TemporaryUnavailable'));
  }
}
async function turns(db: Connection, sql: string, session: string): Promise<PaperAiReadingTurn[]> {
  try {return await rows(db, sql, [session], false, row => {
    // This original JSON column is decoded before any other column or the next row.
    const source = text(row, '5'); let messages; try {messages = MessagesSerde.decode(Buffer.from(source));} catch (cause) {const conversion = new Error('FromSqlConversionFailure'); Object.assign(conversion, {column: 5, dataType: 'Text', cause}); throw conversion;}
    return {id: text(row, '0'), sessionId: text(row, '1'), ordinal: integer(row, '2'), userMessage: text(row, '3'), assistantMessage: text(row, '4'), messages, providerId: text(row, '6'), modelId: text(row, '7'), reasoningEffort: optionalText(row, '8'), contextWindowTokens: optionalInteger(row, '9'), contextWindowSource: optionalText(row, '10'), status: text(row, '11'), inputHash: optionalText(row, '12'), outputHash: optionalText(row, '13'), inputTokens: optionalInteger(row, '14'), outputTokens: optionalInteger(row, '15'), errorCode: optionalText(row, '16'), errorMessage: optionalText(row, '17'), conceptRetrievalEnabled: boolean(row, '18'), conceptRetrievalTraceId: optionalText(row, '19'), createdAt: text(row, '20'), finishedAt: optionalText(row, '21')};
  });} catch (cause) {if (!(cause instanceof Error)) throw cause; if (cause instanceof AiError) throw cause; throw AiError.fromDatabase(cause);}
}
export async function archive(db: Connection, resources: ReadingHistoryResources, id: string): Promise<boolean> {try {return BigInt((await db.run(resources.sessionArchive, [id])).changes) > 0n;} catch (cause) {throw sqlFailure(cause, 'archive');}}
export async function snapshotAttachments(db: Connection, resources: ReadingHistoryResources, id: string): Promise<readonly (readonly [string, string, string])[]> {try {return await rows(db, resources.bootstrapAttachments, [id], false, row => [text(row, '0'), text(row, '1'), text(row, '2')] as const);} catch (cause) {throw sqlFailure(cause instanceof AiError && cause.kind === 'Database' ? cause.databaseError : cause, 'source-read');}}
// Node statement adapter. Map each row before reading its successor, including nested summary reads.
async function rows<T>(db: Connection, sql: string, args: readonly string[], first: boolean, map: (row: SqlRow) => T | Promise<T>): Promise<T[]> {
  let statement; const mode = db.integerMode; db.configure('integerMode', 'bigint');
  try {statement = await db.prepare(sql); await statement.bind([...args]); const result: T[] = []; for (;;) {const raw = await statement.get({rowMode: 'array'}); if (raw === undefined) break; if (!Array.isArray(raw)) throw new Error('invalid_column_type'); const row = Object.fromEntries(raw.map((value, index) => [String(index), value])); result.push(await map(row)); if (first) break;} return result;}
  finally {try {await statement?.finalize().catch(() => {}); /* Original statement Drop ignores finalize failure. */} finally {db.configure('integerMode', mode);}}
}
