/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_context/preparation.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type NativeFailure, NativeFailureSerde} from "../literature-hbs/failure.wire.mts";

export interface PreparationDiagnostic {
  readonly "failure": (NativeFailure | null);
  readonly "imageObjectWriteStarted": boolean;
  readonly "savedImageAssetCount": bigint;
}

export const PreparationDiagnosticSerde = defineSerde<PreparationDiagnostic>({kind:'struct',denyUnknown:false,fields:{
  "failure": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => NativeFailureSerde.shape}}, skipNone: true},
  "imageObjectWriteStarted": {shape: {kind: 'bool'}},
  "savedImageAssetCount": {shape: {kind: 'usize'}}
}});
