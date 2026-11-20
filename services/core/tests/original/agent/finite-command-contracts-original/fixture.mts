// Shared test syntax only. Real serde/producers remain the original owners.
import {readFileSync} from 'node:fs';import {randomUUID} from 'node:crypto';
import {readShape,writeShape,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export {randomUUID};export {mutable,record,array} from '../model-contracts-original/fixture.mts';
export const id=(value:number)=>`00000000-0000-0000-0000-${value.toString(16).padStart(12,'0')}`,nil=id(0);
export const from=<T,>(serde:Serde<T>,value:JsonValue):T=>serde.decode(encodeJsonValue(value));
export const to=<T,>(serde:Serde<T>,value:T):JsonValue=>writeShape(serde.shape,value);
export const fixture=(name:string):JsonValue=>decodeJsonValue(readFileSync(new URL('./fixtures/'+name,import.meta.url)));
export const summary=(idValue:string,title='研究对话')=>({internal:false,id:idValue,title,archived:false,durable_count:8n,created_at:'2026-09-10T00:00:00.000Z',updated_at:'2026-09-10T00:00:00.000Z'});
