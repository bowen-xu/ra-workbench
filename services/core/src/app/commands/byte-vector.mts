import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';

/** Original Vec<u8> JSON contract; the retained view is not a backing buffer. */
export const CommandByteVectorSerde = defineSerde<Uint8Array>({
  kind: 'transform', shape: {kind: 'array', item: {kind: 'u8'}},
  decode: value => Uint8Array.from(value as number[]),
  encode: value => Array.from(value as Uint8Array),
});
