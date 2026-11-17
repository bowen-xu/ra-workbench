/** One-time generated Serde boundary from packages/agent-core/src/context/compaction_hooks/output.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface SessionStartOutput {
  readonly "continue": boolean;
  readonly "stopReason": (string | null);
  readonly "suppressOutput": boolean;
  readonly "systemMessage": (string | null);
  readonly "hookSpecificOutput": (SessionStartSpecificOutput | null);
}

export const SessionStartOutputSerde = defineSerde<SessionStartOutput>({kind:'struct',denyUnknown:true,fields:{
  "continue": {shape: {kind: 'bool'}, default: false},
  "stopReason": {shape: {kind: 'option', item: {kind: 'string'}}},
  "suppressOutput": {shape: {kind: 'bool'}, default: false},
  "systemMessage": {shape: {kind: 'option', item: {kind: 'string'}}},
  "hookSpecificOutput": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SessionStartSpecificOutputSerde.shape}}}
}});

export interface SessionStartSpecificOutput {
  readonly "hookEventName": SessionStartEvent;
  readonly "additionalContext": (string | null);
}

export const SessionStartSpecificOutputSerde = defineSerde<SessionStartSpecificOutput>({kind:'struct',denyUnknown:true,fields:{
  "hookEventName": {shape: {kind: 'ref', resolve: () => SessionStartEventSerde.shape}},
  "additionalContext": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export type SessionStartEvent =
  "SessionStart";

export const SessionStartEventSerde = defineSerde<SessionStartEvent>({kind:'enum',variants:[
{name:"SessionStart",shape:{kind:'unit'},unit:true}
]});
