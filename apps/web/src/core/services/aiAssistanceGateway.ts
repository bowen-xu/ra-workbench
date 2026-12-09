import { getAppRuntime, runtimeAgentGateway } from "../runtime/appRuntime";
import { invoke, isDesktopRuntime } from "../runtime/platformCore";
import type {
  AiCandidate,
  AiCandidateRevisionDraft,
  AiCredentialSummary,
  AiCredentialUpdate,
  AiOverviewConfirmationResult,
  AiOverviewConfirmationUndoDraft,
  AiOverviewFieldConfirmationDraft,
  AiRun,
  AiTaskPreview,
  AiTaskSpecDraft,
  ChatGptAccountStatus,
  ChatGptLoginStart,
  ConceptRetrievalPreview,
  ConceptRetrievalPreviewDraft,
  LlmConfiguration,
  LlmModelRouteDraft,
  LlmModelKind,
  LlmProviderConfigDraft,
  LlmProviderId,
  LlmProviderModels,
  PaperAiReadingPrepareResult,
  PaperAnalysisStartDraft,
  PaperAnalysisWorkflow,
} from "@research-assistant/core/ai";
import providerDefaults from "@research-assistant/core/ai/provider-defaults";

import {
  decodeAiCredentialSummary,
  decodeAiRun,
  decodeAiTaskPreview,
  decodeChatGptAccountStatus,
  decodeChatGptLoginStart,
  decodeLlmConfiguration,
  decodeLlmProviderModels,
  decodePaperAiReadingPrepareResult,
  decodePaperAnalysisWorkflow,
} from "./aiDecoders";
import {
  decodeAiCandidate,
  decodeAiCandidateListBestEffort,
  decodeAiOverviewConfirmationResult,
} from "./aiCandidateDecoders";
import { decodeConceptRetrievalPreview } from "./conceptRetrievalDecoders";

export interface AiAssistanceGateway {
  getLlmConfiguration(): Promise<LlmConfiguration>;
  saveLlmProviderConfig(draft: LlmProviderConfigDraft): Promise<LlmConfiguration>;
  saveLlmModelRoutes(drafts: readonly LlmModelRouteDraft[]): Promise<LlmConfiguration>;
  fetchLlmProviderModels(providerId: LlmProviderId, refresh?: boolean): Promise<LlmProviderModels>;
  getChatGptAccountStatus(): Promise<ChatGptAccountStatus>;
  startChatGptLogin(): Promise<ChatGptLoginStart>;
  cancelChatGptLogin(loginId: string): Promise<boolean>;
  logoutChatGpt(): Promise<boolean>;
  setCredential(update: AiCredentialUpdate): Promise<AiCredentialSummary>;
  deleteCredential(providerId: AiCredentialUpdate["providerId"]): Promise<AiCredentialSummary>;
  previewTask(draft: AiTaskSpecDraft): Promise<AiTaskPreview>;
  startRun(draft: AiTaskSpecDraft): Promise<AiRun>;
  startPaperAnalysis(draft: PaperAnalysisStartDraft): Promise<PaperAnalysisWorkflow>;
  cancelPaperAnalysis(clientRequestId: string): Promise<boolean>;
  getLatestPaperAnalysisWorkflow(paperId: string): Promise<PaperAnalysisWorkflow | undefined>;
  getRun(runId: string): Promise<AiRun>;
  getLatestRun(taskKind: string, scopeObjectId: string): Promise<AiRun | undefined>;
  cancelRun(runId: string): Promise<boolean>;
  listCandidates(projectId?: string, scope?: { readonly paperId: string }): Promise<readonly AiCandidate[]>;
  reviseCandidate(draft: AiCandidateRevisionDraft): Promise<AiCandidate>;
  confirmOverviewFields(draft: AiOverviewFieldConfirmationDraft): Promise<AiOverviewConfirmationResult>;
  undoOverviewConfirmation(draft: AiOverviewConfirmationUndoDraft): Promise<AiOverviewConfirmationResult>;
  recordEvidenceInspection(candidateId: string, candidateRevision: number, evidenceItemId: string): Promise<boolean>;
  preparePaperReadingContext(paperId: string, attachmentIds: readonly string[]): Promise<PaperAiReadingPrepareResult>;
  previewConceptRetrieval(draft: ConceptRetrievalPreviewDraft): Promise<ConceptRetrievalPreview>;
  cancelConceptRetrievalPreview(clientRequestId: string): Promise<boolean>;
}

async function invokeDecoded<T>(
  command: string,
  args: Record<string, unknown>,
  decode: (value: unknown) => T | undefined,
): Promise<T> {
  const value = await invoke<unknown>(command, args);
  const decoded = decode(value);
  if (decoded === undefined) {
    throw new Error("桌面核心返回了不兼容的 AI 数据；本次结果未被采用。");
  }
  return decoded;
}

const desktopGateway: AiAssistanceGateway = {
  async getLlmConfiguration() {
    return invokeDecoded("get_llm_configuration", {}, decodeLlmConfiguration);
  },
  async saveLlmProviderConfig(draft) {
    return invokeDecoded("save_llm_provider_config", { draft }, decodeLlmConfiguration);
  },
  async saveLlmModelRoutes(drafts) {
    return invokeDecoded("save_llm_model_routes", { drafts }, decodeLlmConfiguration);
  },
  async fetchLlmProviderModels(providerId, refresh = false) {
    return invokeDecoded("fetch_llm_provider_models", { providerId, refresh }, decodeLlmProviderModels);
  },
  async getChatGptAccountStatus() {
    return invokeDecoded("get_chatgpt_account_status", {}, decodeChatGptAccountStatus);
  },
  async startChatGptLogin() {
    return invokeDecoded("start_chatgpt_login", {}, decodeChatGptLoginStart);
  },
  async cancelChatGptLogin(loginId) {
    return invokeDecoded("cancel_chatgpt_login", { loginId }, (value) =>
      typeof value === "boolean" ? value : undefined);
  },
  async logoutChatGpt() {
    return invokeDecoded("logout_chatgpt", {}, (value) =>
      typeof value === "boolean" ? value : undefined);
  },
  async setCredential(update) {
    return invokeDecoded(
      "set_ai_credential",
      { providerId: update.providerId, apiKey: update.apiKey },
      decodeAiCredentialSummary,
    );
  },
  async deleteCredential(providerId) {
    return invokeDecoded("delete_ai_credential", { providerId }, decodeAiCredentialSummary);
  },
  async previewTask(draft) {
    return invokeDecoded("preview_ai_task", { draft }, decodeAiTaskPreview);
  },
  async startRun(draft) {
    return invokeDecoded("start_ai_run", { draft }, decodeAiRun);
  },
  async startPaperAnalysis(draft) {
    return invokeDecoded("start_paper_analysis_workflow", { draft }, decodePaperAnalysisWorkflow);
  },
  async cancelPaperAnalysis(clientRequestId) {
    return invokeDecoded("cancel_paper_analysis_workflow", { clientRequestId }, (value) =>
      typeof value === "boolean" ? value : undefined);
  },
  async getLatestPaperAnalysisWorkflow(paperId) {
    const result = await invoke<unknown>("get_latest_paper_analysis_workflow", { paperId });
    if (result === null) return undefined;
    const decoded = decodePaperAnalysisWorkflow(result);
    if (decoded === undefined) throw new Error("论文分析工作流返回结构无效");
    return decoded;
  },
  async getRun(runId) {
    return invokeDecoded("get_ai_run", { runId }, decodeAiRun);
  },
  async getLatestRun(taskKind, scopeObjectId) {
    const result = await invoke<unknown>("get_latest_ai_run", { taskKind, scopeObjectId });
    if (result === null) return undefined;
    const run = decodeAiRun(result);
    if (run === undefined) throw new Error("AI 任务历史返回结构无效");
    return run;
  },
  async cancelRun(runId) {
    return invokeDecoded("cancel_ai_run", { runId }, (value) =>
      typeof value === "boolean" ? value : undefined);
  },
  async listCandidates(projectId, scope) {
    return invokeDecoded("list_ai_candidates", { projectId, ...(scope === undefined ? {} : { paperId: scope.paperId }) }, decodeAiCandidateListBestEffort);
  },
  async reviseCandidate(draft) {
    return invokeDecoded("revise_ai_candidate", { draft }, decodeAiCandidate);
  },
  async confirmOverviewFields(draft) {
    return invokeDecoded("confirm_ai_overview_fields", { draft }, decodeAiOverviewConfirmationResult);
  },
  async undoOverviewConfirmation(draft) {
    return invokeDecoded("undo_ai_overview_confirmation", { draft }, decodeAiOverviewConfirmationResult);
  },
  async recordEvidenceInspection(candidateId, candidateRevision, evidenceItemId) {
    return invokeDecoded(
      "record_ai_evidence_inspection",
      { candidateId, candidateRevision, evidenceItemId },
      (value) => typeof value === "boolean" ? value : undefined,
    );
  },
  async preparePaperReadingContext(paperId, attachmentIds) {
    return invokeDecoded(
      "prepare_paper_ai_reading_context",
      { paperId, attachmentIds },
      decodePaperAiReadingPrepareResult,
    );
  },
  async previewConceptRetrieval(draft) {
    return invokeDecoded("preview_concept_retrieval", { draft }, decodeConceptRetrievalPreview);
  },
  async cancelConceptRetrievalPreview(clientRequestId) {
    return invokeDecoded("cancel_concept_retrieval_preview", { clientRequestId }, (value) =>
      typeof value === "boolean" ? value : undefined);
  },
};

function unavailable(): never {
  throw new Error("AI provider 设置只在桌面应用中可用；浏览器预览不会保存凭据或调用外部服务。");
}

const browserLlmConfiguration: LlmConfiguration = {
  providers: providerDefaults.providers.map((provider) => ({
    providerId: provider.id as LlmProviderId,
    displayName: provider.displayName,
    authMode: provider.authMode as "api-key" | "chatgpt-login",
    protocol: provider.protocol as "openai-compatible" | "codex-cli",
    modelKinds: provider.modelKinds as readonly LlmModelKind[],
    defaultBaseUrls: provider.defaultBaseUrls,
    baseUrl: provider.defaultBaseUrls[0] ?? "",
    usesDefaultBaseUrl: true,
    enabled: false,
    timeoutMs: 60_000,
    credentialConfigured: false,
  })),
  defaultModels: [
    { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text" },
    { routeKind: "default", routeId: "embedding", label: "Embedding 模型", modelKind: "embedding" },
    { routeKind: "default", routeId: "vision", label: "视觉模型", modelKind: "vision" },
  ],
  useCases: [
    { routeKind: "use_case", routeId: "selection_explanation", label: "解释所选内容", modelKind: "text" },
    { routeKind: "use_case", routeId: "paper_profile_classification", label: "生成文献画像", modelKind: "text" },
    { routeKind: "use_case", routeId: "paper_overview", label: "生成论文概览", modelKind: "vision" },
    { routeKind: "use_case", routeId: "paper_reading_chat", label: "论文 AI 阅读对话", modelKind: "vision" },
    { routeKind: "use_case", routeId: "paper_suggestions", label: "生成阅读建议", modelKind: "text" },
    { routeKind: "use_case", routeId: "reference_extraction", label: "提取参考文献", modelKind: "text" },
    { routeKind: "use_case", routeId: "matrix_synthesis", label: "多文献综合", modelKind: "text" },
  ],
};

const browserGateway: AiAssistanceGateway = {
  async getLlmConfiguration() { return browserLlmConfiguration; },
  async saveLlmProviderConfig() { return unavailable(); },
  async saveLlmModelRoutes() { return unavailable(); },
  async fetchLlmProviderModels() { return unavailable(); },
  async getChatGptAccountStatus() { return unavailable(); },
  async startChatGptLogin() { return unavailable(); },
  async cancelChatGptLogin() { return unavailable(); },
  async logoutChatGpt() { return unavailable(); },
  async setCredential() { return unavailable(); },
  async deleteCredential() { return unavailable(); },
  async previewTask() { return unavailable(); },
  async startRun() { return unavailable(); },
  async startPaperAnalysis() { return unavailable(); },
  async cancelPaperAnalysis() { return unavailable(); },
  async getLatestPaperAnalysisWorkflow() { return undefined; },
  async getRun() { return unavailable(); },
  async getLatestRun() { return undefined; },
  async cancelRun() { return unavailable(); },
  async listCandidates() { return []; },
  async reviseCandidate() { return unavailable(); },
  async confirmOverviewFields() { return unavailable(); },
  async undoOverviewConfirmation() { return unavailable(); },
  async recordEvidenceInspection() { return unavailable(); },
  async preparePaperReadingContext() { return unavailable(); },
  async previewConceptRetrieval() { return unavailable(); },
  async cancelConceptRetrievalPreview() { return unavailable(); },
};

const selectedGateway = new Proxy(desktopGateway, { get(_target, property) {
  const gateway = isDesktopRuntime() || getAppRuntime().nativeAgentPreview ? desktopGateway : browserGateway;
  const member: unknown = Reflect.get(gateway, property);
  return typeof member === "function" ? member.bind(gateway) : member;
} });
const liveGateway = runtimeAgentGateway("getAiAssistanceGateway", selectedGateway);
/** Application assembly can wrap this transport with domain-owned admission.
 * Plugin SDK consumers use getAiAssistanceGateway and its selected application port.
 */
export function getAiAssistanceTransport(): AiAssistanceGateway { return selectedGateway; }
export function getAiAssistanceGateway(): AiAssistanceGateway { return liveGateway; }

export { aiAssistanceErrorMessage } from "./aiAssistanceErrorMessage";
