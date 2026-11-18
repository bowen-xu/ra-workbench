/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/native/diagnostics.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {Outcome} from "../../agent/repository/stop-hook-audit.wire.mts";
import {OutcomeSerde} from "../../agent/repository/stop-hook-audit.wire.mts";
import type {SafeDatabaseError} from "./safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "./safe-database-error.wire.mts";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SaveOutcome} from "../literature-catalog/save/error.wire.mts";
import {SaveOutcomeSerde} from "../literature-catalog/save/error.wire.mts";
import type {QueryOutcome} from "../literature-nal-query/error.wire.mts";
import {QueryOutcomeSerde} from "../literature-nal-query/error.wire.mts";
import type {BootstrapOutcome} from "../literature-nal-bootstrap/outcome.wire.mts";
import {BootstrapOutcomeSerde} from "../literature-nal-bootstrap/outcome.wire.mts";
import type {BootstrapProblem} from "../literature-nal-bootstrap/outcome.wire.mts";
import {BootstrapProblemSerde} from "../literature-nal-bootstrap/outcome.wire.mts";
import type {AnnotationOutcome} from "../literature-nal-annotation/outcome.wire.mts";
import {AnnotationOutcomeSerde} from "../literature-nal-annotation/outcome.wire.mts";
import type {AnnotationProblem} from "../literature-nal-annotation/outcome.wire.mts";
import {AnnotationProblemSerde} from "../literature-nal-annotation/outcome.wire.mts";
import type {MutationOutcome} from "../literature-nal-mutation/outcome.wire.mts";
import {MutationOutcomeSerde} from "../literature-nal-mutation/outcome.wire.mts";
import type {MutationProblem} from "../literature-nal-mutation/outcome.wire.mts";
import {MutationProblemSerde} from "../literature-nal-mutation/outcome.wire.mts";
import type {DecisionSqlState} from "../literature-duplicates/execute.wire.mts";
import {DecisionSqlStateSerde} from "../literature-duplicates/execute.wire.mts";
import type {UndoFailure} from "../literature-duplicate-undo/outcome.wire.mts";
import {UndoFailureSerde} from "../literature-duplicate-undo/outcome.wire.mts";
import type {MergeFailure} from "../literature-duplicate-merge/outcome.wire.mts";
import {MergeFailureSerde} from "../literature-duplicate-merge/outcome.wire.mts";
import type {LifecycleFailure} from "../literature-lifecycle/outcome.wire.mts";
import {LifecycleFailureSerde} from "../literature-lifecycle/outcome.wire.mts";
import type {TrashCleanupFailure} from "../literature-trash-cleanup/outcome.wire.mts";
import {TrashCleanupFailureSerde} from "../literature-trash-cleanup/outcome.wire.mts";
import type {MetadataFailure} from "../literature-metadata/outcome.wire.mts";
import {MetadataFailureSerde} from "../literature-metadata/outcome.wire.mts";
import type {ImportJobsProgress} from "../literature-import-jobs/failure.wire.mts";
import {ImportJobsProgressSerde} from "../literature-import-jobs/failure.wire.mts";
import type {EvidenceWriteDiagnostic} from "../literature-claims/error.wire.mts";
import {EvidenceWriteDiagnosticSerde} from "../literature-claims/error.wire.mts";
import type {ReferenceFailure} from "../literature-reference-records/outcome.wire.mts";
import {ReferenceFailureSerde} from "../literature-reference-records/outcome.wire.mts";
import type {AttachmentFailure} from "../literature-attachments/failure.wire.mts";
import {AttachmentFailureSerde} from "../literature-attachments/failure.wire.mts";
import type {ConceptFailure} from "../literature-concepts/failure.wire.mts";
import {ConceptFailureSerde} from "../literature-concepts/failure.wire.mts";
import type {PreparationDiagnostic} from "../literature-context/preparation.wire.mts";
import {PreparationDiagnosticSerde} from "../literature-context/preparation.wire.mts";
import type {ReadingUnitFailure} from "../literature-reading-units/failure.wire.mts";
import {ReadingUnitFailureSerde} from "../literature-reading-units/failure.wire.mts";

export interface StorageMutationDiagnostic {
  readonly "phase": string;
  readonly "outcome": Outcome;
  readonly "objectId": (string | null);
  readonly "revision": (bigint | null);
  readonly "databaseError": (SafeDatabaseError | null);
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const StorageMutationDiagnosticSerde = defineSerde<StorageMutationDiagnostic>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "outcome": {shape: {kind: 'ref', resolve: () => OutcomeSerde.shape}},
  "objectId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "revision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "databaseError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});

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
  readonly "queryRollbackError": (SafeDatabaseError | null);
  readonly "queryErrorKind": (string | null);
  readonly "queryExpectedRevision": (bigint | null);
  readonly "bootstrapOutcome": (BootstrapOutcome | null);
  readonly "bootstrapProblem": (BootstrapProblem | null);
  readonly "bootstrapRollbackError": (SafeDatabaseError | null);
  readonly "annotationOutcome": (AnnotationOutcome | null);
  readonly "annotationProblem": (AnnotationProblem | null);
  readonly "annotationRollbackError": (SafeDatabaseError | null);
  readonly "mutationOutcome": (MutationOutcome | null);
  readonly "mutationProblem": (MutationProblem | null);
  readonly "mutationRollbackError": (SafeDatabaseError | null);
  readonly "duplicateSql": (DecisionSqlState | null);
  readonly "duplicateDatabaseError": (SafeDatabaseError | null);
  readonly "duplicateUndo": (UndoFailure | null);
  readonly "duplicateMerge": (MergeFailure | null);
  readonly "literatureLifecycle": (LifecycleFailure | null);
  readonly "trashCleanup": (TrashCleanupFailure | null);
  readonly "literatureMetadata": (MetadataFailure | null);
  readonly "importJobs": (ImportJobsProgress | null);
  readonly "evidenceWrite": (EvidenceWriteDiagnostic | null);
  readonly "derivedView": (StorageMutationDiagnostic | null);
  readonly "relations": (StorageMutationDiagnostic | null);
  readonly "conceptIdentity": (StorageMutationDiagnostic | null);
  readonly "conceptAlgorithm": (StorageMutationDiagnostic<StorageMutationOutcome> | null);
  readonly "evidenceMatrix": (MatrixDiagnostic | null);
  readonly "referenceRecords": (ReferenceFailure | null);
  readonly "attachments": (AttachmentFailure | null);
  readonly "concepts": (ConceptFailure | null);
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
  "queryRollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "queryErrorKind": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "queryExpectedRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "bootstrapOutcome": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => BootstrapOutcomeSerde.shape}}, skipNone: true},
  "bootstrapProblem": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => BootstrapProblemSerde.shape}}, skipNone: true},
  "bootstrapRollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "annotationOutcome": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AnnotationOutcomeSerde.shape}}, skipNone: true},
  "annotationProblem": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AnnotationProblemSerde.shape}}, skipNone: true},
  "annotationRollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "mutationOutcome": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MutationOutcomeSerde.shape}}, skipNone: true},
  "mutationProblem": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MutationProblemSerde.shape}}, skipNone: true},
  "mutationRollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "duplicateSql": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => DecisionSqlStateSerde.shape}}, skipNone: true},
  "duplicateDatabaseError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "duplicateUndo": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => UndoFailureSerde.shape}}, skipNone: true},
  "duplicateMerge": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MergeFailureSerde.shape}}, skipNone: true},
  "literatureLifecycle": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LifecycleFailureSerde.shape}}, skipNone: true},
  "trashCleanup": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => TrashCleanupFailureSerde.shape}}, skipNone: true},
  "literatureMetadata": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MetadataFailureSerde.shape}}, skipNone: true},
  "importJobs": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ImportJobsProgressSerde.shape}}, skipNone: true},
  "evidenceWrite": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => EvidenceWriteDiagnosticSerde.shape}}, skipNone: true},
  "derivedView": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => StorageMutationDiagnosticSerde.shape}}, skipNone: true},
  "relations": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => StorageMutationDiagnosticSerde.shape}}, skipNone: true},
  "conceptIdentity": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => StorageMutationDiagnosticSerde.shape}}, skipNone: true},
  "conceptAlgorithm": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => StorageMutationDiagnosticSerde({kind: 'ref', resolve: () => StorageMutationOutcomeSerde.shape}).shape}}, skipNone: true},
  "evidenceMatrix": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => MatrixDiagnosticSerde.shape}}, skipNone: true},
  "referenceRecords": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ReferenceFailureSerde.shape}}, skipNone: true},
  "attachments": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AttachmentFailureSerde.shape}}, skipNone: true},
  "concepts": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ConceptFailureSerde.shape}}, skipNone: true},
  "currentRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "paperPreparation": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PreparationDiagnosticSerde.shape}}, skipNone: true},
  "readingUnits": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ReadingUnitFailureSerde.shape}}, skipNone: true},
  "paperConfirmation": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => StorageMutationDiagnosticSerde.shape}}, skipNone: true}
}});

export type StorageMutationOutcome =
  "notStarted"
  | "rolledBack"
  | "committed"
  | "unknown"
  | "statementFailed";

export const StorageMutationOutcomeSerde = defineSerde<StorageMutationOutcome>({kind:'enum',variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'unit'},unit:true},
{name:"unknown",shape:{kind:'unit'},unit:true},
{name:"statementFailed",shape:{kind:'unit'},unit:true}
]});
