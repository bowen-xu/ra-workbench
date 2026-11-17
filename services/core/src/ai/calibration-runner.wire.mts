/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/calibration_runner.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface ScenarioFixture {
  readonly "fixtureVersion": bigint;
  readonly "license": string;
  readonly "privacy": string;
  readonly "annotationStatus": string;
  readonly "cases": readonly (Scenario)[];
}

export const ScenarioFixtureSerde = defineSerde<ScenarioFixture>({kind:'struct',denyUnknown:true,fields:{
  "fixtureVersion": {shape: {kind: 'u64'}},
  "license": {shape: {kind: 'string'}},
  "privacy": {shape: {kind: 'string'}},
  "annotationStatus": {shape: {kind: 'string'}},
  "cases": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ScenarioSerde.shape}}}
}});

export interface Scenario {
  readonly "id": string;
  readonly "language": string;
  readonly "category": string;
  readonly "source": string;
  readonly "query": string;
  readonly "expected": JsonValue;
}

export const ScenarioSerde = defineSerde<Scenario>({kind:'struct',denyUnknown:true,fields:{
  "id": {shape: {kind: 'string'}},
  "language": {shape: {kind: 'string'}},
  "category": {shape: {kind: 'string'}},
  "source": {shape: {kind: 'string'}},
  "query": {shape: {kind: 'string'}},
  "expected": {shape: {kind: 'json'}}
}});

export interface CalibrationResponse {
  readonly "kind": string;
  readonly "schemaVersion": bigint;
  readonly "observedAnswerability": string;
  readonly "statements": readonly (CalibrationStatement)[];
}

export const CalibrationResponseSerde = defineSerde<CalibrationResponse>({kind:'struct',denyUnknown:true,fields:{
  "kind": {shape: {kind: 'string'}},
  "schemaVersion": {shape: {kind: 'u64'}},
  "observedAnswerability": {shape: {kind: 'string'}},
  "statements": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => CalibrationStatementSerde.shape}}}
}});

export interface CalibrationStatement {
  readonly "text": string;
  readonly "isSourceStatement": boolean;
  readonly "evidenceIds": readonly (string)[];
}

export const CalibrationStatementSerde = defineSerde<CalibrationStatement>({kind:'struct',denyUnknown:true,fields:{
  "text": {shape: {kind: 'string'}},
  "isSourceStatement": {shape: {kind: 'bool'}},
  "evidenceIds": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface RunArtifact {
  readonly "schemaVersion": bigint;
  readonly "run": RunMetadata;
  readonly "cases": readonly (RunCase)[];
}

export const RunArtifactSerde = defineSerde<RunArtifact>({kind:'struct',denyUnknown:false,fields:{
  "schemaVersion": {shape: {kind: 'u64'}},
  "run": {shape: {kind: 'ref', resolve: () => RunMetadataSerde.shape}},
  "cases": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => RunCaseSerde.shape}}}
}});

export interface RunMetadata {
  readonly "id": string;
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "pipelineVersion": string;
  readonly "promptVersion": string;
  readonly "createdAt": string;
}

export const RunMetadataSerde = defineSerde<RunMetadata>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "pipelineVersion": {shape: {kind: 'string'}},
  "promptVersion": {shape: {kind: 'string'}},
  "createdAt": {shape: {kind: 'string'}}
}});

export interface RunCase {
  readonly "caseId": string;
  readonly "observedAnswerability": string;
  readonly "durationMs": bigint;
  readonly "usage": RunUsage;
  readonly "statements": readonly (RunStatement)[];
}

export const RunCaseSerde = defineSerde<RunCase>({kind:'struct',denyUnknown:false,fields:{
  "caseId": {shape: {kind: 'string'}},
  "observedAnswerability": {shape: {kind: 'string'}},
  "durationMs": {shape: {kind: 'u64'}},
  "usage": {shape: {kind: 'ref', resolve: () => RunUsageSerde.shape}},
  "statements": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => RunStatementSerde.shape}}}
}});

export interface RunUsage {
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
  readonly "cacheHitTokens": (bigint | null);
  readonly "cacheMissTokens": (bigint | null);
  readonly "estimatedCostMicrousd": (bigint | null);
  readonly "costBasis": (string | null);
}

export const RunUsageSerde = defineSerde<RunUsage>({kind:'struct',denyUnknown:false,fields:{
  "inputTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "outputTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "cacheHitTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "cacheMissTokens": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "estimatedCostMicrousd": {shape: {kind: 'option', item: {kind: 'u64'}}},
  "costBasis": {shape: {kind: 'option', item: {kind: 'string'}}}
}});

export interface RunStatement {
  readonly "id": string;
  readonly "text": string;
  readonly "isSourceStatement": boolean;
  readonly "evidence": readonly (RunEvidence)[];
}

export const RunStatementSerde = defineSerde<RunStatement>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "text": {shape: {kind: 'string'}},
  "isSourceStatement": {shape: {kind: 'bool'}},
  "evidence": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => RunEvidenceSerde.shape}}}
}});

export interface RunEvidence {
  readonly "id": string;
  readonly "quote": string;
  readonly "verifierSupport": string;
}

export const RunEvidenceSerde = defineSerde<RunEvidence>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "quote": {shape: {kind: 'string'}},
  "verifierSupport": {shape: {kind: 'string'}}
}});
