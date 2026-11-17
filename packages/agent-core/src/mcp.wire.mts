import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
/** One-time generated Serde boundary from packages/agent-core/src/mcp.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface Request {
  readonly "jsonrpc": string;
  readonly "id": bigint;
  readonly "method": string;
  readonly "params": JsonValue;
}

export const RequestSerde = defineSerde<Request>({kind:'struct',denyUnknown:true,fields:{
  "jsonrpc": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'u64'}},
  "method": {shape: {kind: 'string'}},
  "params": {shape: {kind: 'json'}, default: null}
}});

export interface Response {
  readonly "jsonrpc": string;
  readonly "id": bigint;
  readonly "result": JsonOption;
  readonly "error": (ErrorObject | null);
}

export const ResponseSerde = defineSerde<Response>({kind:'struct',denyUnknown:true,fields:{
  "jsonrpc": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'u64'}},
  "result": {shape: {kind:'jsonOption',binaryTagged:false}},
  "error": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ErrorObjectSerde.shape}}}
}});

export interface ErrorObject {
  readonly "code": bigint;
  readonly "message": string;
}

export const ErrorObjectSerde = defineSerde<ErrorObject>({kind:'struct',denyUnknown:true,fields:{
  "code": {shape: {kind: 'i64'}},
  "message": {shape: {kind: 'string'}}
}});
