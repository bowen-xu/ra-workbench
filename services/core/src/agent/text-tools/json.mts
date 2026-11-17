// Value access only; encoding/decoding remains in the single public Serde/JSON owner.
import {encodeCanonicalJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export type ObjectValue={ [key:string]:JsonValue };
export function object(value:JsonValue|undefined):ObjectValue|null{return value!==undefined&&value!==null&&typeof value==='object'&&!Array.isArray(value)?value:null;}
export function field(value:JsonValue|undefined,key:string):JsonValue|undefined{return object(value)?.[key];}
export function jsonText(value:JsonValue){return new TextDecoder().decode(encodeCanonicalJsonValue(value));}
export function parseJson(text:string){return decodeJsonValue(Buffer.from(text));}
export function sameJson(left:JsonValue,right:JsonValue){return Buffer.from(encodeCanonicalJsonValue(left)).equals(Buffer.from(encodeCanonicalJsonValue(right)));}
export class JournalRowMissing extends Error{readonly code='QueryReturnedNoRows';constructor(){super('Query returned no rows');this.name='QueryReturnedNoRows';}}
export const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);
