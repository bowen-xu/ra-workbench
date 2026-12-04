/** One-time generated Serde boundary from packages/agent-core/src/conversation/catalog.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {SerdeError} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

/** The kind of a conversation binding: the kind of submission its session provides, as
 * stored. Core names only the kinds whose sessions it provides itself; a package declares
 * the kinds it provides, so the wire checks the shape a package can declare and nothing else. */
export type BindingKind = string;
export const BINDING_KIND = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;

export const BindingKindSerde = defineSerde<BindingKind>({kind:'validated',shape:{kind:'string'},validate:(value) => {
  if (typeof value !== "string" || !BINDING_KIND.test(value)) throw new SerdeError();
}});

export interface ConversationBinding {
  readonly "kind": BindingKind;
  readonly "resourceId": string;
}

export const ConversationBindingSerde = defineSerde<ConversationBinding>({kind:'struct',denyUnknown:true,fields:{
  "kind": {shape: {kind: 'ref', resolve: () => BindingKindSerde.shape}},
  "resourceId": {shape: {kind: 'string'}}
}});
