/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/runtime_plugins/literature_nal_bootstrap/outcome.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {BootstrapPhaseV1Serde,BootstrapRejectionV1Serde,type BootstrapPhaseV1,type BootstrapRejectionV1} from "@research-assistant/workbench-backend-sdk/nal-bootstrap";
import {type CaptureError, CaptureErrorSerde} from "./error.wire.mts";
import {type SafeDatabaseError, SafeDatabaseErrorSerde} from "../native/safe-database-error.wire.mts";

export type FailureContext =
  "network"
  | "import"
  | "repair";

export const FailureContextSerde = defineSerde<FailureContext>({kind:'enum',variants:[
{name:"network",shape:{kind:'unit'},unit:true},
{name:"import",shape:{kind:'unit'},unit:true},
{name:"repair",shape:{kind:'unit'},unit:true}
]});

export type BootstrapCause =
  {readonly "kind": "capture"; readonly "diagnostic": CaptureError}
  | {readonly "kind": "database"; readonly "diagnostic": SafeDatabaseError}
  | {readonly "kind": "owner"; readonly "diagnostic": string}
  | {readonly "kind": "rejected"; readonly "diagnostic": BootstrapRejectionV1}
  | {readonly "kind": "invalidStructure"}
  | {readonly "kind": "missingConcept"}
  | {readonly "kind": "invalidBinding"; readonly "diagnostic": string};

export const BootstrapCauseSerde = defineSerde<BootstrapCause>({kind:'enum',tag:"kind",content:"diagnostic",variants:[
{name:"capture",shape:{kind: 'ref', resolve: () => CaptureErrorSerde.shape}},
{name:"database",shape:{kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}},
{name:"owner",shape:{kind: 'string'}},
{name:"rejected",shape:{kind: 'ref', resolve: () => BootstrapRejectionV1Serde.shape}},
{name:"invalidStructure",shape:{kind:'unit'},unit:true},
{name:"missingConcept",shape:{kind:'unit'},unit:true},
{name:"invalidBinding",shape:{kind: 'string'}}
]});

export interface BootstrapProblem {
  readonly "phase": BootstrapPhaseV1;
  readonly "context": FailureContext;
  readonly "cause": BootstrapCause;
}

export const BootstrapProblemSerde = defineSerde<BootstrapProblem>({kind:'struct',denyUnknown:false,fields:{
  "phase": {shape: {kind: 'ref', resolve: () => BootstrapPhaseV1Serde.shape}},
  "context": {shape: {kind: 'ref', resolve: () => FailureContextSerde.shape}},
  "cause": {shape: {kind: 'ref', resolve: () => BootstrapCauseSerde.shape}}
}});

export type BootstrapOutcome =
  {readonly "status": "notStarted"}
  | {readonly "status": "rolledBack"}
  | {readonly "status": "committed"; readonly "revision": bigint}
  | {readonly "status": "unknown"; readonly "observedRevision": (bigint | null)};

export const BootstrapOutcomeSerde = defineSerde<BootstrapOutcome>({kind:'enum',tag:"status",variants:[
{name:"notStarted",shape:{kind:'unit'},unit:true},
{name:"rolledBack",shape:{kind:'unit'},unit:true},
{name:"committed",shape:{kind:'struct',denyUnknown:false,fields:{
  "revision": {shape: {kind: 'i64'}}
}}},
{name:"unknown",shape:{kind:'struct',denyUnknown:false,fields:{
  "observedRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true}
}}}
]});

export interface BootstrapFailure {
  readonly "problem": BootstrapProblem;
  readonly "outcome": BootstrapOutcome;
  readonly "rollbackError": (SafeDatabaseError | null);
}

export const BootstrapFailureSerde = defineSerde<BootstrapFailure>({kind:'struct',denyUnknown:false,fields:{
  "problem": {shape: {kind: 'ref', resolve: () => BootstrapProblemSerde.shape}},
  "outcome": {shape: {kind: 'ref', resolve: () => BootstrapOutcomeSerde.shape}},
  "rollbackError": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true}
}});
