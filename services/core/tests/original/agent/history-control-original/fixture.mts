// Real SQL and SDK codec test helpers; never opened while authoring.
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';import {readFileSync} from 'node:fs';
import {encodeJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {readShape,writeShape,type Serde} from '@research-assistant/workbench-backend-sdk/serde';
export {temporary,timeout} from '../process-original/fixture.mts';export {Notify} from '../cancellation-source-child-original/notify.mts';export {id,nil,record,array,mutable} from '../finite-command-contracts-original/fixture.mts';
export const db=()=>openFixtureConnection();export const wire=(value:JsonValue)=>new TextDecoder().decode(encodeJsonValue(value));
export const fixture=(name:string)=>decodeJsonValue(readFileSync(new URL('./fixtures/'+name,import.meta.url)));
export const from=<T,>(serde:Serde<T>,value:JsonValue)=>readShape(serde.shape,value) as T;export const to=<T,>(serde:Serde<T>,value:T)=>writeShape(serde.shape,value);
export const kind=(expected:string)=>(error:unknown)=>typeof error==='object'&&error!==null&&(('kind'in error&&error.kind===expected)||('code'in error&&error.code===expected));
