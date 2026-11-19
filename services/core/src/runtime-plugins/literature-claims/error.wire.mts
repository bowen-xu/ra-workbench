/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_claims/error.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type SafeDatabaseError, SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";
import {type StorageMutationOutcome as EvidenceOutcome, StorageMutationOutcomeSerde as EvidenceOutcomeSerde} from '../native/storage-mutation.wire.mts';

export interface EvidenceWriteDiagnostic {
  readonly "phase": string;
  readonly "outcome": EvidenceOutcome;
  readonly "objectId": (string | null);
  readonly "databaseError": (SafeDatabaseError | null);
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const EvidenceWriteDiagnosticSerde = defineSerde<EvidenceWriteDiagnostic>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'string'}},
  "outcome": {shape: {kind: 'ref', resolve: () => EvidenceOutcomeSerde.shape}},
  "objectId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "databaseError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
