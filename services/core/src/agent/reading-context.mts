// Original agent/reading_context.rs, c54f796: the needs of an ordered snapshot read on the host's decisions.
import type {PaperContextError} from '../ai/paper-reading-contracts.mts';
import {PaperContextErrorSerde} from '../ai/paper-reading-contracts.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {PreviewCapture} from '../runtime-plugins/literature-context/preview.mts';
/** Missing Native decisions throw the unique Flow::Need, releasing the current transaction before host wait. */
export type ReadingNeed = {kind: 'resources'} | {kind: 'preview'; capture: PreviewCapture};
/** Node thrown-value guard consumes the unique SDK enum. */
export function isPaperContextError(value:unknown):value is PaperContextError{if(typeof value!=='string')return false;try{return PaperContextErrorSerde.decode(encodeJsonValue(value))===value;}catch{return false;}}
