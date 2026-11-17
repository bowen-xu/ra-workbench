/** One-time generated Serde boundary from packages/agent-core/src/context/accounting.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export type AutoCompactionScope =
  "total"
  | "body_after_prefix";

export const AutoCompactionScopeSerde = defineSerde<AutoCompactionScope>({kind:'enum',variants:[
{name:"total",shape:{kind:'unit'},unit:true},
{name:"body_after_prefix",shape:{kind:'unit'},unit:true}
]});
