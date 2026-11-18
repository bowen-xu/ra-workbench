// Original responses_continuation/tests.rs model/input/output/receipt helpers, c54f796.
import {randomUUID} from 'node:crypto';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import {encodeJsonValue,encodeCanonicalJsonValue,decodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ResponsesReceipt} from '../../../../src/agent/model/responses-transport.mts';
export {mutable,record,array} from '../model-contracts-original/fixture.mts';
export {failure} from '../responses-wire-original/fixture.mts';
export const account='00000000-0000-0000-0000-000000000001';
export const otherAccount='00000000-0000-0000-0000-000000000002';
export const nil='00000000-0000-0000-0000-000000000000';
export const model=():ModelIdentity=>({providerId:'fixture',modelId:'model',revision:null});
export const input=():JsonValue[]=>[{role:'user',content:[{type:'input_text',text:'read'}]}];
export const output=():JsonValue[]=>[
  {type:'reasoning',id:'r1',encrypted_content:'opaque-fixture',summary:[]},
  {type:'function_call',id:'f1',call_id:'call1',name:'read',arguments:'{ "path": "main.tex" }'},
];
export function receipt(normalized:JsonValue[],wire:JsonValue[],items:JsonValue[]):ResponsesReceipt {
  return {request_id:randomUUID(),credential_scope_id:account,requested_model:model(),model:model(),
    normalized_input:normalized,authority_items:null,input:wire,output:items};
}
export const messageOutput=(text:string):JsonValue[]=>[
  {type:'message',role:'assistant',content:[{type:'output_text',text}]},
];
export const wire=(value:JsonValue):string=>new TextDecoder().decode(encodeJsonValue(value));
export const canonical=(value:JsonValue):string=>new TextDecoder().decode(encodeCanonicalJsonValue(value));
export const parse=(value:string):JsonValue=>decodeJsonValue(Buffer.from(value));
