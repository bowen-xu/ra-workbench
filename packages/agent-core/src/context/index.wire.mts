/** One-time generated Serde boundary from packages/agent-core/src/context/mod.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface ContextIdentity {
  readonly "scope": string;
  readonly "document_id": string;
  readonly "version": string;
}

export const ContextIdentitySerde = defineSerde<ContextIdentity>({kind:'struct',denyUnknown:false,fields:{
  "scope": {shape: {kind: 'string'}},
  "document_id": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'string'}}
}});

export interface ContextFragment {
  readonly "source": string;
  readonly "key": string;
  readonly "priority": number;
  readonly "content": string;
}

export const ContextFragmentSerde = defineSerde<ContextFragment>({kind:'struct',denyUnknown:false,fields:{
  "source": {shape: {kind: 'string'}},
  "key": {shape: {kind: 'string'}},
  "priority": {shape: {kind: 'i32'}},
  "content": {shape: {kind: 'string'}}
}});

export interface ContextSnapshot {
  readonly "identity": ContextIdentity;
  readonly "turn_id": string;
  readonly "fragments": readonly (ContextFragment)[];
}

export const ContextSnapshotSerde = defineSerde<ContextSnapshot>({kind:'struct',denyUnknown:false,fields:{
  "identity": {shape: {kind: 'ref', resolve: () => ContextIdentitySerde.shape}},
  "turn_id": {shape: {kind: 'string'}},
  "fragments": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ContextFragmentSerde.shape}}}
}});
