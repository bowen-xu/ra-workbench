// Original notes/agent_rewrite/tests.rs fixture methods, fixed c54f796.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {encodeJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {InlineRewrite} from '../../../src/notes/agent-rewrite.mts';
export type ObjectValue={ [key:string]:JsonValue };
export interface Inline extends ObjectValue{kind:string;items:JsonValue[];}
export interface Block extends ObjectValue{id:string;type:string;props:ObjectValue;content:Inline;children:JsonValue[];}
export const hash=(text:string):string=>createHash('sha256').update(text).digest('hex');
export const json=(value:JsonValue):string=>new TextDecoder().decode(encodeJsonValue(value));
export function object(value:JsonValue|undefined):ObjectValue{assert.ok(value!==null&&value!==undefined&&typeof value==='object'&&!Array.isArray(value));return value;}
export function array(value:JsonValue|undefined):JsonValue[]{assert.ok(Array.isArray(value));return value;}
export function inline(text:string):Inline{return{kind:'inline',items:[{type:'text',text,styles:['bold']}]};}
export function block(id:string):Block{return{id,type:'paragraph',props:{alignment:'left'},content:inline('Original'),children:[]};}
export function source(blocks:JsonValue[],selected:string|null):ContextText{
  const page='00000000-0000-0000-0000-000000000001',text=json({schemaVersion:1n,pageId:page,title:'Synthetic',pageRevision:4n,blocks});
  return{sourceId:`note:${hash(json([page,selected]))}`,kind:'note',resourceId:page,revision:`revision:4:sha256:${hash(text)}`,
    anchor:json({schemaVersion:1n,pageId:page,pageRevision:4n,blockId:selected}),text};
}
export function edit(id:string):InlineRewrite{return{blockId:id,content:inline('Revised 中文 📝')};}
export function raw(text:string):ObjectValue{return object(decodeJsonValue(new TextEncoder().encode(text)));}
