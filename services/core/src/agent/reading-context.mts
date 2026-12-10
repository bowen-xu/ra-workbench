// Original agent/reading_context.rs, c54f796: paper context error guard.
import type {PaperContextError} from '../ai/paper-reading-contracts.mts';
import {PaperContextErrorSerde} from '../ai/paper-reading-contracts.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
/** Node thrown-value guard consumes the unique SDK enum. */
export function isPaperContextError(value:unknown):value is PaperContextError{if(typeof value!=='string')return false;try{return PaperContextErrorSerde.decode(encodeJsonValue(value))===value;}catch{return false;}}
