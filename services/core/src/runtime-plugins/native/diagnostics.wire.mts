/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/native/diagnostics.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {StorageMutationDiagnostic, StorageMutationOutcome} from './storage-mutation.wire.mts';
import {StorageMutationDiagnosticSerde, StorageMutationOutcomeSerde} from './storage-mutation.wire.mts';
export type {StorageMutationDiagnostic, StorageMutationOutcome} from './storage-mutation.wire.mts';
export {StorageMutationDiagnosticSerde, StorageMutationOutcomeSerde} from './storage-mutation.wire.mts';
import type {MatrixDiagnostic} from '../literature-matrix/error.mts';
import type {SafeDatabaseError} from "./safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "./safe-database-error.wire.mts";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SaveOutcome} from "../literature-catalog/save/error.wire.mts";
import {SaveOutcomeSerde} from "../literature-catalog/save/error.wire.mts";
import type {QueryOutcome} from "../literature-nal-query/error.wire.mts";
import {QueryOutcomeSerde} from "../literature-nal-query/error.wire.mts";
import type {AttachmentFailure} from "../literature-attachments/failure.wire.mts";
import {AttachmentFailureSerde} from "../literature-attachments/failure.wire.mts";
import type {PreparationDiagnostic} from "../literature-context/preparation.wire.mts";
import {PreparationDiagnosticSerde} from "../literature-context/preparation.wire.mts";
import type {ReadingUnitFailure} from "../literature-reading-units/failure.wire.mts";
import {ReadingUnitFailureSerde} from "../literature-reading-units/failure.wire.mts";

const MatrixDiagnosticSerde = StorageMutationDiagnosticSerde;

export interface NativeTerminationDiagnostic {
  readonly "operation": string;
  readonly "kind": string;
  readonly "rawOsError": number;
}

export const NativeTerminationDiagnosticSerde = defineSerde<NativeTerminationDiagnostic>({kind:'struct',denyUnknown:false,fields:{
  "operation": {shape: {kind: 'string'}},
  "kind": {shape: {kind: 'string'}},
  "rawOsError": {shape: {kind: 'i32'}}
}});

export interface NativeHostError {
  readonly "code": string;
  readonly "message": string;
  readonly "pluginId": string;
  readonly "packageKey": (string | null);
  readonly "instanceId": (string | null);
  readonly "requestId": (string | null);
  readonly "operationId": (string | null);
  readonly "exitCode": (number | null);
  readonly "signal": (number | null);
  readonly "cleanupError": (string | null);
  readonly "terminationError": (NativeTerminationDiagnostic | null);
  readonly "dataError": (PluginDataError | null);
  readonly "saveOutcome": (SaveOutcome | null);
  readonly "saveDatabaseError": (SafeDatabaseError | null);
  readonly "saveRollbackError": (SafeDatabaseError | null);
  readonly "queryOutcome": (QueryOutcome | null);
  readonly "queryDatabaseError": (SafeDatabaseError | null);
  readonly "evidenceMatrix": (MatrixDiagnostic | null);
  readonly "attachments": (AttachmentFailure | null);
  readonly "currentRevision": (bigint | null);
  readonly "paperPreparation": (PreparationDiagnostic | null);
  readonly "readingUnits": (ReadingUnitFailure | null);
  readonly "paperConfirmation": (StorageMutationDiagnostic | null);
}

export const NativeHostErrorSerde = defineSerde<NativeHostError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "message": {shape: {kind: 'string'}},
  "pluginId": {shape: {kind: 'string'}},
  "packageKey": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "instanceId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "requestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "operationId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "exitCode": {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true},
  "signal": {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true},
  "cleanupError": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "terminationError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NativeTerminationDiagnosticSerde.shape}}, skipNone: true},
  "dataError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PluginDataErrorSerde.shape}}, skipNone: true},
  "saveOutcome": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SaveOutcomeSerde.shape}}, skipNone: true},
  "saveDatabaseError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "saveRollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "queryOutcome": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => QueryOutcomeSerde.shape}}, skipNone: true},
  "queryDatabaseError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "evidenceMatrix": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MatrixDiagnosticSerde.shape}}, skipNone: true},
  "attachments": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AttachmentFailureSerde.shape}}, skipNone: true},
  "currentRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "paperPreparation": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PreparationDiagnosticSerde.shape}}, skipNone: true},
  "readingUnits": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ReadingUnitFailureSerde.shape}}, skipNone: true},
  "paperConfirmation": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => StorageMutationDiagnosticSerde.shape}}, skipNone: true}
}});
