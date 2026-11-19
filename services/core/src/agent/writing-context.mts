import {WritingContextErrorSerde, type WritingContextError} from '@research-assistant/workbench-backend-sdk/writing-context';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original agent/writing_context.rs, c54f796: request-local reads borrow Core's original SQL snapshot.
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {WritingContextRequest} from '@research-assistant/workbench-backend-sdk/writing-context';
import type {Input} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {Connection} from '../storage/connection.mts';
import type {WritingScope} from './writing-resources.mts';
export type {WritingContextBuffer, WritingContextError, WritingContextFile, WritingContextRequest, WritingContextSelection} from '@research-assistant/workbench-backend-sdk/writing-context';
export {WritingContextBufferSerde, WritingContextErrorSerde, WritingContextFileSerde, WritingContextRequestSerde, WritingContextSelectionSerde, writingContextErrorMessage} from '@research-assistant/workbench-backend-sdk/writing-context';
export type SelectedWritingContext = (db: Connection, root: string, request: WritingContextRequest) => Promise<readonly ContextText[]>;
export type CurrentWritingFile = (db: Connection, root: string, manuscript: string, path: string) => Promise<readonly ContextText[]>;
export interface WritingContextSource {selected: SelectedWritingContext; currentFile: CurrentWritingFile}
export type ContextNeed = Input;
/** Suspensions throw the unique Flow<WritingContextError,ContextNeed>; owners settle SQL before awaiting. */
export type ContextRead<T> = Promise<T>;
export abstract class WritingContextReader {
  resourceScope(): WritingScope | null {return null;}
  abstract selected(db: Connection, root: string, request: WritingContextRequest): ContextRead<readonly ContextText[]>;
  abstract currentFile(db: Connection, root: string, manuscript: string, path: string): ContextRead<readonly ContextText[]>;
}

/** Node thrown-value boundary for the original SDK-owned finite enum. */
export function isWritingContextError(value:unknown):value is WritingContextError{if(typeof value!=='string')return false;try{return WritingContextErrorSerde.decode(encodeJsonValue(value))===value;}catch{return false;}}
