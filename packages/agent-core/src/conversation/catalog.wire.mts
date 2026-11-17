/** One-time generated Serde boundary from packages/agent-core/src/conversation/catalog.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export type BindingKind =
  "manuscript"
  | "paper"
  | "note"
  | "readingNote";

export const BindingKindSerde = defineSerde<BindingKind>({kind:'enum',variants:[
{name:"manuscript",shape:{kind:'unit'},unit:true},
{name:"paper",shape:{kind:'unit'},unit:true},
{name:"note",shape:{kind:'unit'},unit:true},
{name:"readingNote",shape:{kind:'unit'},unit:true}
]});

export interface ConversationBinding {
  readonly "kind": BindingKind;
  readonly "resourceId": string;
}

export const ConversationBindingSerde = defineSerde<ConversationBinding>({kind:'struct',denyUnknown:true,fields:{
  "kind": {shape: {kind: 'ref', resolve: () => BindingKindSerde.shape}},
  "resourceId": {shape: {kind: 'string'}}
}});
