/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/error.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type NativeHostError, NativeHostErrorSerde} from "../runtime-plugins/native/diagnostics.wire.mts";

export interface AiCommandError {
  readonly "code": string;
  readonly "message": string;
  readonly "details": CommandErrorDetails;
}

export const AiCommandErrorSerde = defineSerde<AiCommandError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}},
  "details": {shape: {kind: 'ref', resolve: () => CommandErrorDetailsSerde.shape}}
}});

export type CommandErrorDetails =
  {readonly "nativeFailure": (NativeHostError | null)}
  | Map<string, JsonValue>;

export const CommandErrorDetailsSerde = defineSerde<CommandErrorDetails>({kind:'enum',untagged:true,variants:[
{name:"Native",shape:{kind:'struct',denyUnknown:false,fields:{
  "nativeFailure": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NativeHostErrorSerde.shape}}, skipNone: true}
}}},
{name:"AnalysisWorkflow",shape:{kind: 'ref', resolve: () => MapSerde({kind: 'string'}, {kind: 'json'}).shape}}
]});
