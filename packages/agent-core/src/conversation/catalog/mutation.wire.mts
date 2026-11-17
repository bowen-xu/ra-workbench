/** One-time generated Serde boundary from packages/agent-core/src/conversation/catalog/mutation.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface CatalogMutationDiagnostic {
  readonly "operationId": string;
  readonly "epoch": (string | null);
  readonly "sqlFence": (string | null);
  readonly "phase": string;
  readonly "sqliteCode": (string | null);
  readonly "sqliteExtendedCode": (number | null);
  readonly "safeCause": string;
}

export const CatalogMutationDiagnosticSerde = defineSerde<CatalogMutationDiagnostic>({kind:'struct',denyUnknown:false,fields:{
  "operationId": {shape: {kind:'uuid'}},
  "epoch": {shape: {kind: 'option', item: {kind:'uuid'}}},
  "sqlFence": {shape: {kind: 'option', item: {kind: 'string'}}},
  "phase": {shape: {kind: 'string'}},
  "sqliteCode": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sqliteExtendedCode": {shape: {kind: 'option', item: {kind: 'i32'}}},
  "safeCause": {shape: {kind: 'string'}}
}});
