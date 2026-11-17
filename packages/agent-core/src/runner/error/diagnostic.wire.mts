/** One-time generated Serde boundary from packages/agent-core/src/runner/error/diagnostic.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface Fields {
  readonly "code": string;
  readonly "phase": string;
  readonly "safeCause": string;
  readonly "conversationId": (string | null);
  readonly "requestId": (string | null);
  readonly "turnId": (string | null);
  readonly "operationId": (string | null);
  readonly "contextSnapshotId": (string | null);
  readonly "childConversationId": (string | null);
  readonly "childTurnId": (string | null);
  readonly "childContextSnapshotId": (string | null);
  readonly "childArchiveIntentVersion": (number | null);
  readonly "childArchiveOperationId": (string | null);
  readonly "childArchiveExpectedWatermark": (bigint | null);
  readonly "manuscriptId": (string | null);
  readonly "leaseId": (string | null);
  readonly "resultId": (string | null);
  readonly "callId": (string | null);
  readonly "callRequestId": (string | null);
  readonly "targetRequestId": (string | null);
  readonly "journalRequestId": (string | null);
  readonly "sqliteCode": (string | null);
  readonly "sqliteExtendedCode": (number | null);
}

export const FieldsSerde = defineSerde<Fields>({kind:'struct',denyUnknown:true,fields:{
  "code": {shape: {kind: 'string'}},
  "phase": {shape: {kind: 'string'}},
  "safeCause": {shape: {kind: 'string'}},
  "conversationId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "requestId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "turnId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "operationId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "contextSnapshotId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "childConversationId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "childTurnId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "childContextSnapshotId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "childArchiveIntentVersion": {shape: {kind: 'option', item: {kind: 'u8'}}, skipNone: true, default: null},
  "childArchiveOperationId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "childArchiveExpectedWatermark": {shape: {kind: 'option', item: {kind: 'u64'}}, skipNone: true, default: null},
  "manuscriptId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "leaseId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "resultId": {shape: {kind: 'option', item: {kind:'uuid'}}, skipNone: true, default: null},
  "callId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "callRequestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "targetRequestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "journalRequestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "sqliteCode": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "sqliteExtendedCode": {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true, default: null}
}});
