/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/model.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import {type ProviderCapabilities, ProviderCapabilitiesSerde} from "./provider/model.wire.mts";
import {type LlmModelSelection, LlmModelSelectionSerde} from "./reading-contracts.wire.mts";
import {type AiEvidencePreview, AiEvidencePreviewSerde} from "@research-assistant/workbench-backend-sdk/generation/evidence";
import {type AiOverviewProfileContext, AiOverviewProfileContextSerde} from "@research-assistant/workbench-backend-sdk/candidate-contracts";
import {type AiMatrixSynthesisContext, AiMatrixSynthesisContextSerde, type LlmModelSelectionDraft, LlmModelSelectionDraftSerde} from "@research-assistant/workbench-backend-sdk/generation";

export interface AiRunProgressEvent {
  readonly "runId": string;
  readonly "sequence": bigint;
}

export const AiRunProgressEventSerde = defineSerde<AiRunProgressEvent>({kind:'struct',denyUnknown:false,fields:{
  "runId": {shape: {kind: 'string'}},
  "sequence": {shape: {kind: 'u64'}}
}});

export interface AiProviderSettingsDraft {
  readonly "providerId": string;
  readonly "enabled": boolean;
  readonly "baseUrl": string;
  readonly "region": string;
  readonly "modelId": string;
  readonly "thinkingMode": string;
  readonly "timeoutMs": bigint;
}

export const AiProviderSettingsDraftSerde = defineSerde<AiProviderSettingsDraft>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "enabled": {shape: {kind: 'bool'}},
  "baseUrl": {shape: {kind: 'string'}},
  "region": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "thinkingMode": {shape: {kind: 'string'}},
  "timeoutMs": {shape: {kind: 'i64'}}
}});

export interface AiProviderSettings {
  readonly "providerId": string;
  readonly "providerKind": string;
  readonly "enabled": boolean;
  readonly "baseUrl": string;
  readonly "region": string;
  readonly "modelId": string;
  readonly "thinkingMode": string;
  readonly "timeoutMs": bigint;
  readonly "isCloud": boolean;
  readonly "credentialConfigured": boolean;
  readonly "credentialMask": (string | null);
  readonly "updatedAt": string;
}

export const AiProviderSettingsSerde = defineSerde<AiProviderSettings>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "providerKind": {shape: {kind: 'string'}},
  "enabled": {shape: {kind: 'bool'}},
  "baseUrl": {shape: {kind: 'string'}},
  "region": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "thinkingMode": {shape: {kind: 'string'}},
  "timeoutMs": {shape: {kind: 'i64'}},
  "isCloud": {shape: {kind: 'bool'}},
  "credentialConfigured": {shape: {kind: 'bool'}},
  "credentialMask": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "updatedAt": {shape: {kind: 'string'}}
}});

export interface AiScopeItem {
  readonly "id": string;
  readonly "ordinal": bigint;
  readonly "itemKind": string;
  readonly "objectId": string;
  readonly "parentObjectId": (string | null);
  readonly "contentSha256": (string | null);
  readonly "objectRevision": (bigint | null);
  readonly "snapshotHash": string;
  readonly "createdAt": string;
}

export const AiScopeItemSerde = defineSerde<AiScopeItem>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "ordinal": {shape: {kind: 'i64'}},
  "itemKind": {shape: {kind: 'string'}},
  "objectId": {shape: {kind: 'string'}},
  "parentObjectId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "contentSha256": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "objectRevision": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "snapshotHash": {shape: {kind: 'string'}},
  "createdAt": {shape: {kind: 'string'}}
}});

export interface AiTaskPreview {
  readonly "taskKind": string;
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "reasoningEffort": (string | null);
  readonly "isCloud": boolean;
  readonly "scopeHash": string;
  readonly "inputItemCount": bigint;
  readonly "scopeItems": readonly (AiScopeItem)[];
  readonly "requiresCloudConsent": boolean;
  readonly "evidencePreview": readonly (AiEvidencePreview)[];
  readonly "overviewProfile": (AiOverviewProfileContext | null);
  readonly "suggestionCandidateKind": (string | null);
  readonly "matrixSynthesisContext": (AiMatrixSynthesisContext | null);
}

export const AiTaskPreviewSerde = defineSerde<AiTaskPreview>({kind:'struct',denyUnknown:false,fields:{
  "taskKind": {shape: {kind: 'string'}},
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "reasoningEffort": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "isCloud": {shape: {kind: 'bool'}},
  "scopeHash": {shape: {kind: 'string'}},
  "inputItemCount": {shape: {kind: 'i64'}},
  "scopeItems": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => AiScopeItemSerde.shape}}},
  "requiresCloudConsent": {shape: {kind: 'bool'}},
  "evidencePreview": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => AiEvidencePreviewSerde.shape}}},
  "overviewProfile": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiOverviewProfileContextSerde.shape}}, skipNone: true},
  "suggestionCandidateKind": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "matrixSynthesisContext": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiMatrixSynthesisContextSerde.shape}}, skipNone: true}
}});

export interface AiOverviewRetryContext {
  readonly "candidateId": string;
  readonly "baseRevision": bigint;
  readonly "targetFields": readonly (string)[];
}

export const AiOverviewRetryContextSerde = defineSerde<AiOverviewRetryContext>({kind:'struct',denyUnknown:false,fields:{
  "candidateId": {shape: {kind: 'string'}},
  "baseRevision": {shape: {kind: 'i64'}},
  "targetFields": {shape: {kind: 'array', item: {kind: 'string'}}}
}});

export interface AiAttentionFeedbackDraft {
  readonly "candidateId": string;
  readonly "candidateRevision": bigint;
  readonly "suggestionId": string;
  readonly "feedbackKind": string;
  readonly "note": string;
  readonly "idempotencyKey": string;
}

export const AiAttentionFeedbackDraftSerde = defineSerde<AiAttentionFeedbackDraft>({kind:'struct',denyUnknown:false,fields:{
  "candidateId": {shape: {kind: 'string'}},
  "candidateRevision": {shape: {kind: 'i64'}},
  "suggestionId": {shape: {kind: 'string'}},
  "feedbackKind": {shape: {kind: 'string'}},
  "note": {shape: {kind: 'string'}},
  "idempotencyKey": {shape: {kind: 'string'}}
}});

export interface AiCandidateSummaryVersionDraft {
  readonly "candidateId": string;
  readonly "candidateRevision": bigint;
  readonly "idempotencyKey": string;
}

export const AiCandidateSummaryVersionDraftSerde = defineSerde<AiCandidateSummaryVersionDraft>({kind:'struct',denyUnknown:false,fields:{
  "candidateId": {shape: {kind: 'string'}},
  "candidateRevision": {shape: {kind: 'i64'}},
  "idempotencyKey": {shape: {kind: 'string'}}
}});

export interface AiCandidateSummarySelectionDraft {
  readonly "candidateId": string;
  readonly "candidateRevision": bigint;
  readonly "summaryVersionId": string;
}

export const AiCandidateSummarySelectionDraftSerde = defineSerde<AiCandidateSummarySelectionDraft>({kind:'struct',denyUnknown:false,fields:{
  "candidateId": {shape: {kind: 'string'}},
  "candidateRevision": {shape: {kind: 'i64'}},
  "summaryVersionId": {shape: {kind: 'string'}}
}});

export interface AiCandidateSummaryDiscardDraft {
  readonly "candidateId": string;
  readonly "candidateRevision": bigint;
  readonly "keepSummaryVersionId": string;
}

export const AiCandidateSummaryDiscardDraftSerde = defineSerde<AiCandidateSummaryDiscardDraft>({kind:'struct',denyUnknown:false,fields:{
  "candidateId": {shape: {kind: 'string'}},
  "candidateRevision": {shape: {kind: 'i64'}},
  "keepSummaryVersionId": {shape: {kind: 'string'}}
}});

export interface AiRunStage {
  readonly "id": string;
  readonly "runId": string;
  readonly "stageKind": string;
  readonly "attempt": bigint;
  readonly "status": string;
  readonly "inputHash": (string | null);
  readonly "outputHash": (string | null);
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
  readonly "durationMs": (bigint | null);
  readonly "errorCode": (string | null);
  readonly "errorMessage": (string | null);
  readonly "startedAt": (string | null);
  readonly "finishedAt": (string | null);
  readonly "createdAt": string;
}

export const AiRunStageSerde = defineSerde<AiRunStage>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "runId": {shape: {kind: 'string'}},
  "stageKind": {shape: {kind: 'string'}},
  "attempt": {shape: {kind: 'i64'}},
  "status": {shape: {kind: 'string'}},
  "inputHash": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "outputHash": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "inputTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "outputTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "durationMs": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "errorCode": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "errorMessage": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "startedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "finishedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "createdAt": {shape: {kind: 'string'}}
}});

export interface AiRun {
  readonly "id": string;
  readonly "taskKind": string;
  readonly "status": string;
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "reasoningEffort": (string | null);
  readonly "pipelineVersion": string;
  readonly "promptVersion": string;
  readonly "outputSchemaVersion": bigint;
  readonly "userGoal": string;
  readonly "scopeHash": string;
  readonly "inputItemCount": bigint;
  readonly "maxInputTokens": bigint;
  readonly "maxOutputTokens": bigint;
  readonly "timeoutMs": bigint;
  readonly "cloudConsentVersion": (string | null);
  readonly "cloudConsentedAt": (string | null);
  readonly "cancelRequested": boolean;
  readonly "inputTokens": (bigint | null);
  readonly "outputTokens": (bigint | null);
  readonly "cacheHitTokens": (bigint | null);
  readonly "cacheMissTokens": (bigint | null);
  readonly "errorCode": (string | null);
  readonly "errorMessage": (string | null);
  readonly "createdAt": string;
  readonly "startedAt": (string | null);
  readonly "finishedAt": (string | null);
  readonly "updatedAt": string;
  readonly "scopeItems": readonly (AiScopeItem)[];
  readonly "stages": readonly (AiRunStage)[];
  readonly "overviewRetry": (AiOverviewRetryContext | null);
  readonly "overviewProfile": (AiOverviewProfileContext | null);
  readonly "suggestionCandidateKind": (string | null);
  readonly "matrixSynthesisContext": (AiMatrixSynthesisContext | null);
  readonly "sharedConversationId": (string | null);
  readonly "sharedRequestId": (string | null);
  readonly "sharedTurnId": (string | null);
  readonly "sharedTurnOutcome": (string | null);
  readonly "sharedCandidateId": (string | null);
  readonly "sharedTerminalStatus": (string | null);
}

export const AiRunSerde = defineSerde<AiRun>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "taskKind": {shape: {kind: 'string'}},
  "status": {shape: {kind: 'string'}},
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "reasoningEffort": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "pipelineVersion": {shape: {kind: 'string'}},
  "promptVersion": {shape: {kind: 'string'}},
  "outputSchemaVersion": {shape: {kind: 'i64'}},
  "userGoal": {shape: {kind: 'string'}},
  "scopeHash": {shape: {kind: 'string'}},
  "inputItemCount": {shape: {kind: 'i64'}},
  "maxInputTokens": {shape: {kind: 'i64'}},
  "maxOutputTokens": {shape: {kind: 'i64'}},
  "timeoutMs": {shape: {kind: 'i64'}},
  "cloudConsentVersion": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "cloudConsentedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "cancelRequested": {shape: {kind: 'bool'}},
  "inputTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "outputTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "cacheHitTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "cacheMissTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "errorCode": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "errorMessage": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "createdAt": {shape: {kind: 'string'}},
  "startedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "finishedAt": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "updatedAt": {shape: {kind: 'string'}},
  "scopeItems": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => AiScopeItemSerde.shape}}},
  "stages": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => AiRunStageSerde.shape}}},
  "overviewRetry": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiOverviewRetryContextSerde.shape}}, skipNone: true},
  "overviewProfile": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiOverviewProfileContextSerde.shape}}, skipNone: true},
  "suggestionCandidateKind": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "matrixSynthesisContext": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => AiMatrixSynthesisContextSerde.shape}}, skipNone: true},
  "sharedConversationId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "sharedRequestId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "sharedTurnId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "sharedTurnOutcome": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "sharedCandidateId": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "sharedTerminalStatus": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface AiProviderOverview {
  readonly "settings": AiProviderSettings;
  readonly "capabilities": ProviderCapabilities;
}

export const AiProviderOverviewSerde = defineSerde<AiProviderOverview>({kind:'struct',denyUnknown:false,fields:{
  "settings": {shape: {kind: 'ref', resolve: () => AiProviderSettingsSerde.shape}},
  "capabilities": {shape: {kind: 'ref', resolve: () => ProviderCapabilitiesSerde.shape}}
}});

export interface AiProviderTestResult {
  readonly "providerId": string;
  readonly "modelId": string;
  readonly "reachable": boolean;
  readonly "message": string;
}

export const AiProviderTestResultSerde = defineSerde<AiProviderTestResult>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "modelId": {shape: {kind: 'string'}},
  "reachable": {shape: {kind: 'bool'}},
  "message": {shape: {kind: 'string'}}
}});

export interface LlmProviderConfigDraft {
  readonly "providerId": string;
  readonly "enabled": boolean;
  readonly "baseUrl": string;
  readonly "timeoutMs": bigint;
}

export const LlmProviderConfigDraftSerde = defineSerde<LlmProviderConfigDraft>({kind:'struct',denyUnknown:true,fields:{
  "providerId": {shape: {kind: 'string'}},
  "enabled": {shape: {kind: 'bool'}},
  "baseUrl": {shape: {kind: 'string'}},
  "timeoutMs": {shape: {kind: 'i64'}}
}});

export interface LlmProviderConfig {
  readonly "providerId": string;
  readonly "displayName": string;
  readonly "authMode": string;
  readonly "protocol": string;
  readonly "modelKinds": readonly (string)[];
  readonly "defaultBaseUrls": readonly (string)[];
  readonly "baseUrl": string;
  readonly "usesDefaultBaseUrl": boolean;
  readonly "enabled": boolean;
  readonly "timeoutMs": bigint;
  readonly "credentialConfigured": boolean;
  readonly "credentialMask": (string | null);
}

export const LlmProviderConfigSerde = defineSerde<LlmProviderConfig>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "displayName": {shape: {kind: 'string'}},
  "authMode": {shape: {kind: 'string'}},
  "protocol": {shape: {kind: 'string'}},
  "modelKinds": {shape: {kind: 'array', item: {kind: 'string'}}},
  "defaultBaseUrls": {shape: {kind: 'array', item: {kind: 'string'}}},
  "baseUrl": {shape: {kind: 'string'}},
  "usesDefaultBaseUrl": {shape: {kind: 'bool'}},
  "enabled": {shape: {kind: 'bool'}},
  "timeoutMs": {shape: {kind: 'i64'}},
  "credentialConfigured": {shape: {kind: 'bool'}},
  "credentialMask": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface LlmModelRouteDraft {
  readonly "routeKind": string;
  readonly "routeId": string;
  readonly "selection": (LlmModelSelectionDraft | null);
}

export const LlmModelRouteDraftSerde = defineSerde<LlmModelRouteDraft>({kind:'struct',denyUnknown:true,fields:{
  "routeKind": {shape: {kind: 'string'}},
  "routeId": {shape: {kind: 'string'}},
  "selection": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LlmModelSelectionDraftSerde.shape}}}
}});

export interface LlmModelRoute {
  readonly "routeKind": string;
  readonly "routeId": string;
  readonly "label": string;
  readonly "modelKind": string;
  readonly "selection": (LlmModelSelection | null);
}

export const LlmModelRouteSerde = defineSerde<LlmModelRoute>({kind:'struct',denyUnknown:false,fields:{
  "routeKind": {shape: {kind: 'string'}},
  "routeId": {shape: {kind: 'string'}},
  "label": {shape: {kind: 'string'}},
  "modelKind": {shape: {kind: 'string'}},
  "selection": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LlmModelSelectionSerde.shape}}}
}});

export interface LlmConfiguration {
  readonly "providers": readonly (LlmProviderConfig)[];
  readonly "defaultModels": readonly (LlmModelRoute)[];
  readonly "useCases": readonly (LlmModelRoute)[];
}

export const LlmConfigurationSerde = defineSerde<LlmConfiguration>({kind:'struct',denyUnknown:false,fields:{
  "providers": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => LlmProviderConfigSerde.shape}}},
  "defaultModels": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => LlmModelRouteSerde.shape}}},
  "useCases": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => LlmModelRouteSerde.shape}}}
}});

export interface LlmProviderModels {
  readonly "providerId": string;
  readonly "models": readonly (LlmModelDescriptor)[];
  readonly "catalog": (LlmCatalogStatus | null);
}

export const LlmProviderModelsSerde = defineSerde<LlmProviderModels>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "models": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => LlmModelDescriptorSerde.shape}}},
  "catalog": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LlmCatalogStatusSerde.shape}}, skipNone: true}
}});

export interface LlmCatalogStatus {
  readonly "source": string;
  readonly "stale": boolean;
  readonly "fetchedAt": bigint;
}

export const LlmCatalogStatusSerde = defineSerde<LlmCatalogStatus>({kind:'struct',denyUnknown:false,fields:{
  "source": {shape: {kind: 'string'}},
  "stale": {shape: {kind: 'bool'}},
  "fetchedAt": {shape: {kind: 'u64'}}
}});

export interface LlmModelDescriptor {
  readonly "id": string;
  readonly "displayName": string;
  readonly "description": string;
  readonly "isDefault": boolean;
  readonly "defaultReasoningEffort": (string | null);
  readonly "supportedReasoningEfforts": readonly (string)[];
  readonly "supportsFastMode": boolean;
  readonly "contextWindowTokens": (bigint | null);
  readonly "contextWindowSource": (string | null);
}

export const LlmModelDescriptorSerde = defineSerde<LlmModelDescriptor>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "displayName": {shape: {kind: 'string'}},
  "description": {shape: {kind: 'string'}},
  "isDefault": {shape: {kind: 'bool'}},
  "defaultReasoningEffort": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "supportedReasoningEfforts": {shape: {kind: 'array', item: {kind: 'string'}}},
  "supportsFastMode": {shape: {kind: 'bool'}},
  "contextWindowTokens": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "contextWindowSource": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface ChatGptAccountStatus {
  readonly "runtimeAvailable": boolean;
  readonly "configured": boolean;
  readonly "authType": string;
  readonly "email": (string | null);
  readonly "planType": (string | null);
}

export const ChatGptAccountStatusSerde = defineSerde<ChatGptAccountStatus>({kind:'struct',denyUnknown:false,fields:{
  "runtimeAvailable": {shape: {kind: 'bool'}},
  "configured": {shape: {kind: 'bool'}},
  "authType": {shape: {kind: 'string'}},
  "email": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "planType": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface ChatGptLoginStart {
  readonly "loginId": string;
  readonly "authUrl": string;
}

export const ChatGptLoginStartSerde = defineSerde<ChatGptLoginStart>({kind:'struct',denyUnknown:false,fields:{
  "loginId": {shape: {kind: 'string'}},
  "authUrl": {shape: {kind: 'string'}}
}});
