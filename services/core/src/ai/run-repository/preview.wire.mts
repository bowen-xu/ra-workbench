/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/run_repository/preview.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type AiOverviewRetryContext, AiOverviewRetryContextSerde} from "../model.wire.mts";
import {type AiOverviewProfileContext, AiOverviewProfileContextSerde} from "@research-assistant/workbench-backend-sdk/candidate-contracts";
import {type AiMatrixSynthesisContext, AiMatrixSynthesisContextSerde} from "@research-assistant/workbench-backend-sdk/generation";

export interface ScopeIdentity {
  readonly "schema_version": number;
  readonly "item_kind": string;
  readonly "object_id": string;
  readonly "parent_object_id": (string | null);
  readonly "content_sha256": (string | null);
  readonly "object_revision": (bigint | null);
  readonly "source_version": string;
}

export const ScopeIdentitySerde = defineSerde<ScopeIdentity>({kind:'struct',denyUnknown:false,fields:{
  "schema_version": {shape: {kind: 'u8'}},
  "item_kind": {shape: {kind: 'string'}},
  "object_id": {shape: {kind: 'string'}},
  "parent_object_id": {shape: {kind: 'option', item: {kind: 'string'}}},
  "content_sha256": {shape: {kind: 'option', item: {kind: 'string'}}},
  "object_revision": {shape: {kind: 'option', item: {kind: 'i64'}}},
  "source_version": {shape: {kind: 'string'}}
}});

export interface TaskScopeFingerprint {
  readonly "schema_version": number;
  readonly "task_kind": string;
  readonly "item_snapshot_hashes": readonly (string)[];
  readonly "overview_retry": (AiOverviewRetryContext | null);
  readonly "overview_profile": (AiOverviewProfileContext | null);
  readonly "suggestion_candidate_kind": (string | null);
  readonly "matrix_synthesis_context": (AiMatrixSynthesisContext | null);
}

export const TaskScopeFingerprintSerde = defineSerde<TaskScopeFingerprint>({kind:'struct',denyUnknown:false,fields:{
  "schema_version": {shape: {kind: 'u8'}},
  "task_kind": {shape: {kind: 'string'}},
  "item_snapshot_hashes": {shape: {kind: 'array', item: {kind: 'string'}}},
  "overview_retry": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiOverviewRetryContextSerde.shape}}},
  "overview_profile": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiOverviewProfileContextSerde.shape}}},
  "suggestion_candidate_kind": {shape: {kind: 'option', item: {kind: 'string'}}},
  "matrix_synthesis_context": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiMatrixSynthesisContextSerde.shape}}}
}});
