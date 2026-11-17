/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/native/safe_database_error.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {OriginalSqlFailure, OriginalSqlFailureSerde} from "../../data-interface/original-sql-failure.wire.mts";

export interface SafeDatabaseError {
  readonly "code": string;
  readonly "phase": string;
  readonly "safeCause": string;
  readonly "sqliteCode": (string | null);
  readonly "sqliteExtendedCode": (number | null);
  readonly "originalSqlFailure": (OriginalSqlFailure | null);
}

export const SafeDatabaseErrorSerde = defineSerde<SafeDatabaseError>({kind:'struct',denyUnknown:false,fields:{
  "code": {shape: {kind: 'string'}},
  "phase": {shape: {kind: 'string'}},
  "safeCause": {shape: {kind: 'string'}},
  "sqliteCode": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "sqliteExtendedCode": {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true},
  "originalSqlFailure": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => OriginalSqlFailureSerde.shape}}}
}});
