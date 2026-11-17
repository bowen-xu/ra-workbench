/** One-time generated Serde boundary from packages/agent-core/src/context/accounting/prefill.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface PrefillBaseline {
  readonly "window": (string | null);
  readonly "tokens": bigint;
  readonly "observed": boolean;
}

export const PrefillBaselineSerde = defineSerde<PrefillBaseline>({kind:'struct',denyUnknown:true,fields:{
  "window": {shape: {kind: 'option', item: {kind:'uuid'}}},
  "tokens": {shape: {kind: 'u64'}},
  "observed": {shape: {kind: 'bool'}}
}});
