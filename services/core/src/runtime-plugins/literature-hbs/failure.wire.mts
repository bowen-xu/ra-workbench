/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_hbs/failure.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {HbsOutcome} from "../../hbs-storage/boundary.wire.mts";
import {HbsOutcomeSerde} from "../../hbs-storage/boundary.wire.mts";
import type {PluginDataError} from "../../data-interface/plugin-resources.wire.mts";
import {PluginDataErrorSerde} from "../../data-interface/plugin-resources.wire.mts";
import type {SafeDatabaseError} from "../native/safe-database-error.wire.mts";
import {SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";
import type {NativeTerminationDiagnostic} from "../native/diagnostics.wire.mts";
import {NativeTerminationDiagnosticSerde} from "../native/diagnostics.wire.mts";

export interface NativeFailure {
  readonly "kind": string;
  readonly "phase": string;
  readonly "outcome": HbsOutcome;
  readonly "pluginId": string;
  readonly "code": string;
  readonly "packageKey": (string | null);
  readonly "instanceId": (string | null);
  readonly "nativeRequestId": (string | null);
  readonly "operationId": (string | null);
  readonly "exitCode": (number | null);
  readonly "signal": (number | null);
  readonly "dataError": (PluginDataError | null);
  readonly "databaseError": (SafeDatabaseError | null);
  readonly "rollbackError": (SafeDatabaseError | null);
  readonly "terminationError": (NativeTerminationDiagnostic | null);
}

export const NativeFailureSerde = defineSerde<NativeFailure>({kind:'struct',denyUnknown:false,fields:{
  "kind": {shape: {kind: 'string'}},
  "phase": {shape: {kind: 'string'}},
  "outcome": {shape: {kind: 'ref', resolve: () => HbsOutcomeSerde.shape}},
  "pluginId": {shape: {kind: 'string'}},
  "code": {shape: {kind: 'string'}},
  "packageKey": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "instanceId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "nativeRequestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "operationId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "exitCode": {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true},
  "signal": {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true},
  "dataError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PluginDataErrorSerde.shape}}, skipNone: true},
  "databaseError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  "terminationError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NativeTerminationDiagnosticSerde.shape}}, skipNone: true}
}});
