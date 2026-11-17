/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/word_explanation.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface WordExplanationRequest {
  readonly "word": string;
  readonly "before": string;
  readonly "after": string;
}

export const WordExplanationRequestSerde = defineSerde<WordExplanationRequest>({kind:'struct',denyUnknown:true,fields:{
  "word": {shape: {kind: 'string'}},
  "before": {shape: {kind: 'string'}},
  "after": {shape: {kind: 'string'}}
}});

export interface WordExplanation {
  readonly "translation": string;
  readonly "explanation": string;
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "modelRevision": (string | null);
}

export const WordExplanationSerde = defineSerde<WordExplanation>({kind:'struct',denyUnknown:false,fields:{
  "translation": {shape: {kind: 'string'}},
  "explanation": {shape: {kind: 'string'}},
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "modelRevision": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface ExplanationText {
  readonly "translation": string;
  readonly "explanation": string;
}

export const ExplanationTextSerde = defineSerde<ExplanationText>({kind:'struct',denyUnknown:true,fields:{
  "translation": {shape: {kind: 'string'}},
  "explanation": {shape: {kind: 'string'}}
}});

export type ChatRole =
  "user"
  | "assistant";

export const ChatRoleSerde = defineSerde<ChatRole>({kind:'enum',variants:[
{name:"user",shape:{kind:'unit'},unit:true},
{name:"assistant",shape:{kind:'unit'},unit:true}
]});

export interface ChatMessage {
  readonly "role": ChatRole;
  readonly "text": string;
}

export const ChatMessageSerde = defineSerde<ChatMessage>({kind:'struct',denyUnknown:true,fields:{
  "role": {shape: {kind: 'ref', resolve: () => ChatRoleSerde.shape}},
  "text": {shape: {kind: 'string'}}
}});

export interface WordFollowUpRequest {
  readonly "context": WordExplanationRequest;
  readonly "explanation": ExplanationText;
  readonly "messages": readonly (ChatMessage)[];
}

export const WordFollowUpRequestSerde = defineSerde<WordFollowUpRequest>({kind:'struct',denyUnknown:true,fields:{
  "context": {shape: {kind: 'ref', resolve: () => WordExplanationRequestSerde.shape}},
  "explanation": {shape: {kind: 'ref', resolve: () => ExplanationTextSerde.shape}},
  "messages": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ChatMessageSerde.shape}}}
}});

export interface ReplyText {
  readonly "text": string;
}

export const ReplyTextSerde = defineSerde<ReplyText>({kind:'struct',denyUnknown:true,fields:{
  "text": {shape: {kind: 'string'}}
}});

export interface WordFollowUpReply {
  readonly "text": string;
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "modelRevision": (string | null);
}

export const WordFollowUpReplySerde = defineSerde<WordFollowUpReply>({kind:'struct',denyUnknown:false,fields:{
  "text": {shape: {kind: 'string'}},
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "modelRevision": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});
