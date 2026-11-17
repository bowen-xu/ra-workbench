/** One-time generated Serde boundary from packages/agent-core/src/extensions.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface ExtensionTool {
  readonly "name": string;
  readonly "description": string;
  readonly "input_schema": JsonValue;
}

export const ExtensionToolSerde = defineSerde<ExtensionTool>({kind:'struct',denyUnknown:true,fields:{
  "name": {shape: {kind: 'string'}},
  "description": {shape: {kind: 'string'}},
  "input_schema": {shape: {kind: 'json'}}
}});

export interface ExtensionDescriptor {
  readonly "environment_id": string;
  readonly "server_id": string;
  readonly "revision": string;
  readonly "tools": readonly (ExtensionTool)[];
}

export const ExtensionDescriptorSerde = defineSerde<ExtensionDescriptor>({kind:'struct',denyUnknown:true,fields:{
  "environment_id": {shape: {kind: 'string'}},
  "server_id": {shape: {kind: 'string'}},
  "revision": {shape: {kind: 'string'}},
  "tools": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ExtensionToolSerde.shape}}}
}});
