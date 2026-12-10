/** Migrated from packages/workbench-native-sdk/src/writing_checkpoint.rs at 864a8e559bad8324e60bd030f61c1c7e3c06fc43. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface DocumentOperation {
  readonly "operationId": string;
  readonly "conversationId": string;
  readonly "requestId": string;
  readonly "resultSha256": string;
}

export const DocumentOperationSerde: Serde<DocumentOperation> = defineSerde<DocumentOperation>({kind:'struct',denyUnknown:true,fields:{
  "operationId": {shape: {kind: 'string'}},
  "conversationId": {shape: {kind: 'string'}},
  "requestId": {shape: {kind: 'string'}},
  "resultSha256": {shape: {kind: 'string'}}
}});

export interface EditorReceipt {
  readonly "operationId": string;
  readonly "sessionId": string;
  readonly "revision": string;
  readonly "text": string;
  readonly "stateVersion": (bigint | null);
}

export const EditorReceiptSerde: Serde<EditorReceipt> = defineSerde<EditorReceipt>({kind:'struct',denyUnknown:true,fields:{
  "operationId": {shape: {kind: 'string'}},
  "sessionId": {shape: {kind: 'string'}},
  "revision": {shape: {kind: 'string'}},
  "text": {shape: {kind: 'string'}},
  "stateVersion": {shape: {kind: 'presentOption', item: {kind: 'u64'}}, skipNone: true, default: null}
}});

export interface SaveIntent {
  readonly "operationId": string;
  readonly "version": bigint;
  readonly "expectedSha256": string;
  readonly "targetSha256": string;
}

export const SaveIntentSerde: Serde<SaveIntent> = defineSerde<SaveIntent>({kind:'struct',denyUnknown:true,fields:{
  "operationId": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'u64'}},
  "expectedSha256": {shape: {kind: 'string'}},
  "targetSha256": {shape: {kind: 'string'}}
}});

export interface DocumentCheckpoint {
  readonly "schemaVersion": number;
  readonly "manuscriptId": string;
  readonly "relativePath": string;
  readonly "version": bigint;
  readonly "content": string;
  readonly "reviewBaseline": string;
  readonly "savedSha256": string;
  readonly "savedVersion": bigint;
  readonly "operations": readonly (DocumentOperation)[];
  readonly "saveIntent": (SaveIntent | null);
  readonly "editorReceipt": (EditorReceipt | null);
}

export const DocumentCheckpointSerde: Serde<DocumentCheckpoint> = defineSerde<DocumentCheckpoint>({kind:'struct',denyUnknown:true,fields:{
  "schemaVersion": {shape: {kind: 'u32'}},
  "manuscriptId": {shape: {kind: 'string'}},
  "relativePath": {shape: {kind: 'string'}},
  "version": {shape: {kind: 'u64'}},
  "content": {shape: {kind: 'string'}},
  "reviewBaseline": {shape: {kind: 'string'}},
  "savedSha256": {shape: {kind: 'string'}},
  "savedVersion": {shape: {kind: 'u64'}},
  "operations": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => DocumentOperationSerde.shape}}},
  "saveIntent": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SaveIntentSerde.shape}}, required: true},
  "editorReceipt": {shape: {kind: 'presentOption', item: {kind: 'ref', resolve: () => EditorReceiptSerde.shape}}, skipNone: true, default: null}
}});

export interface CheckpointRecord {
  readonly "revision": bigint;
  readonly "checkpoint": DocumentCheckpoint;
}

export const CheckpointRecordSerde: Serde<CheckpointRecord> = defineSerde<CheckpointRecord>({kind:'struct',denyUnknown:false,fields:{
  "revision": {shape: {kind: 'u64'}},
  "checkpoint": {shape: {kind: 'ref', resolve: () => DocumentCheckpointSerde.shape}}
}});

