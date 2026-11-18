/** One-time generated Serde boundary from packages/agent-core/src/text_patch/backend.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type TextEdit, TextEditSerde} from "./matching.wire.mts";

export interface TextSnapshot {
  readonly "path": string;
  readonly "name": (string | null);
  readonly "text": string;
  readonly "version": string;
}

export const TextSnapshotSerde = defineSerde<TextSnapshot>({kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}},
  "name": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "text": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'string'}}
}});

export interface TextChange {
  readonly "path": string;
  readonly "destination": (string | null);
  readonly "before": (TextSnapshot | null);
  readonly "after": (string | null);
  readonly "edits": readonly (TextEdit)[];
}

export const TextChangeSerde = defineSerde<TextChange>({kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}},
  "destination": {shape: {kind: 'option', item: {kind: 'string'}}},
  "before": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => TextSnapshotSerde.shape}}},
  "after": {shape: {kind: 'option', item: {kind: 'string'}}},
  "edits": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => TextEditSerde.shape}}, default: []}
}});

export interface TargetResult {
  readonly "path": string;
  readonly "name": (string | null);
  readonly "status": TargetStatus;
  readonly "message": string;
  readonly "changeId": (string | null);
  readonly "generation": (bigint | null);
}

export const TargetResultSerde = defineSerde<TargetResult>({kind:'struct',denyUnknown:true,fields:{
  "path": {shape: {kind: 'string'}},
  "name": {shape: {kind: 'option', item: {kind: 'string'}}, default: null},
  "status": {shape: {kind: 'ref', resolve: () => TargetStatusSerde.shape}},
  "message": {shape: {kind: 'string'}},
  "changeId": {shape: {kind: 'option', item: {kind: 'string'}}, aliases: ["proposalId"], default: null},
  "generation": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true, default: null}
}});

export type TargetStatus =
  "applied"
  | "proposed"
  | "failed"
  | "unknown";

export const TargetStatusSerde = defineSerde<TargetStatus>({kind:'enum',variants:[
{name:"applied",shape:{kind:'unit'},unit:true},
{name:"proposed",shape:{kind:'unit'},unit:true},
{name:"failed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true}
]});
