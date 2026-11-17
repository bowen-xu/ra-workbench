/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/paper_reading.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface OpenAiCompatibleVisionRequest {
  readonly "model": string;
  readonly "messages": readonly (OpenAiCompatibleVisionMessage)[];
  readonly "response_format": (OpenAiCompatibleVisionResponseFormat | null);
  readonly "stream": boolean;
  readonly "stream_options": (OpenAiCompatibleVisionStreamOptions | null);
}

export const OpenAiCompatibleVisionRequestSerde = defineSerde<OpenAiCompatibleVisionRequest>({kind:'struct',denyUnknown:false,fields:{
  "model": {shape: {kind: 'string'}},
  "messages": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => OpenAiCompatibleVisionMessageSerde.shape}}},
  "response_format": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => OpenAiCompatibleVisionResponseFormatSerde.shape}}, skipNone: true},
  "stream": {shape: {kind: 'bool'}},
  "stream_options": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => OpenAiCompatibleVisionStreamOptionsSerde.shape}}, skipNone: true}
}});

export interface OpenAiCompatibleVisionStreamOptions {
  readonly "include_usage": boolean;
}

export const OpenAiCompatibleVisionStreamOptionsSerde = defineSerde<OpenAiCompatibleVisionStreamOptions>({kind:'struct',denyUnknown:false,fields:{
  "include_usage": {shape: {kind: 'bool'}}
}});

export interface OpenAiCompatibleVisionResponseFormat {
  readonly "type": string;
}

export const OpenAiCompatibleVisionResponseFormatSerde = defineSerde<OpenAiCompatibleVisionResponseFormat>({kind:'struct',denyUnknown:false,fields:{
  "type": {shape: {kind: 'string'}}
}});

export interface OpenAiCompatibleVisionMessage {
  readonly "role": string;
  readonly "content": readonly (OpenAiCompatibleVisionContentPart)[];
}

export const OpenAiCompatibleVisionMessageSerde = defineSerde<OpenAiCompatibleVisionMessage>({kind:'struct',denyUnknown:false,fields:{
  "role": {shape: {kind: 'string'}},
  "content": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => OpenAiCompatibleVisionContentPartSerde.shape}}}
}});

export type OpenAiCompatibleVisionContentPart =
  {readonly "type": "text"; readonly "text": string}
  | {readonly "type": "image_url"; readonly "image_url": OpenAiCompatibleVisionImageUrl};

export const OpenAiCompatibleVisionContentPartSerde = defineSerde<OpenAiCompatibleVisionContentPart>({kind:'enum',tag:"type",variants:[
{name:"text",shape:{kind:'struct',denyUnknown:false,fields:{
  "text": {shape: {kind: 'string'}}
}}},
{name:"image_url",shape:{kind:'struct',denyUnknown:false,fields:{
  "image_url": {shape: {kind: 'ref', resolve: () => OpenAiCompatibleVisionImageUrlSerde.shape}}
}}}
]});

export interface OpenAiCompatibleVisionImageUrl {
  readonly "url": string;
}

export const OpenAiCompatibleVisionImageUrlSerde = defineSerde<OpenAiCompatibleVisionImageUrl>({kind:'struct',denyUnknown:false,fields:{
  "url": {shape: {kind: 'string'}}
}});
