/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/knowledge_contracts.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type AiCommandError, AiCommandErrorSerde} from "./error.wire.mts";
import {type NativeHostError, NativeHostErrorSerde} from "../runtime-plugins/native/diagnostics.wire.mts";

export interface KnowledgeCommandError {
  readonly "code": string;
  readonly "message": string;
  readonly "currentRevision": (bigint | null);
}

export const KnowledgeCommandErrorSerde = defineSerde<KnowledgeCommandError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}},
  "currentRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true}
}});

export type CaptureCommandError =
  {readonly Knowledge: KnowledgeCommandError}
  | {readonly Technical: CaptureTechnicalError};

export const CaptureCommandErrorSerde = defineSerde<CaptureCommandError>({kind:'enum',untagged:true,retainVariant:true,variants:[
{name:"Knowledge",shape:{kind: 'ref', resolve: () => KnowledgeCommandErrorSerde.shape}},
{name:"Technical",shape:{kind: 'ref', resolve: () => CaptureTechnicalErrorSerde.shape}}
]});

export interface CaptureTechnicalError {
  readonly "error": AiCommandError;
  readonly "currentRevision": (bigint | null);
}

export const CaptureTechnicalErrorSerde = defineSerde<CaptureTechnicalError>({kind:'struct',denyUnknown:false,fields:{
  "error": {shape: {kind: 'ref', resolve: () => AiCommandErrorSerde.shape}, flatten: true},
  "currentRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true}
}});

export type KnowledgeRouteError =
  NativeHostError;

export const KnowledgeRouteErrorSerde = defineSerde<KnowledgeRouteError>({kind:'enum',untagged:true,variants:[
{name:"Native",shape:{kind: 'ref', resolve: () => NativeHostErrorSerde.shape}}
]});
