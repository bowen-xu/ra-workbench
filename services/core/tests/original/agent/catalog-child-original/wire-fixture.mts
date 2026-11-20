import {encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
// Use the typed codec backed by the original shape; JSON integers retain exact values.
export function decode<T>(serde:Serde<T>,value:JsonValue):T{return serde.decode(encodeJsonValue(value));}
