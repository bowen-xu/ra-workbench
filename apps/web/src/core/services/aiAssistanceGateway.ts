import { getAppRuntime, runtimeAgentGateway } from "../runtime/appRuntime";
import { invoke, isDesktopRuntime } from "../runtime/platformCore";
import type {
  AiCredentialSummary,
  AiCredentialUpdate,
  AiRun,
  AiTaskPreview,
  AiTaskSpecDraft,
  ChatGptAccountStatus,
  ChatGptLoginStart,
  LlmAuthMode,
  LlmConfiguration,
  LlmModelRouteDraft,
  LlmModelKind,
  LlmProtocol,
  LlmProviderConfigDraft,
  LlmProviderId,
  LlmProviderModels,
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
} from "./aiDecoders";

export type ExtendedLlmProviderId = LlmProviderId | "gemini";
export type ExtendedLlmProtocol = LlmProtocol | "openai-responses" | "openai-chat";
export type ExtendedCredentialProviderId = AiCredentialUpdate["providerId"] | "openai" | "gemini";

export interface ExtendedLlmProviderConfigDraft extends Omit<LlmProviderConfigDraft, "providerId"> {
  readonly providerId: ExtendedLlmProviderId;
  readonly authMode?: LlmAuthMode | null;
  readonly protocol?: ExtendedLlmProtocol | null;
}

export interface ExtendedAiCredentialUpdate extends Omit<AiCredentialUpdate, "providerId"> {
  readonly providerId: ExtendedCredentialProviderId;
}

export interface AiAssistanceGateway {
  getLlmConfiguration(): Promise<LlmConfiguration>;
  saveLlmProviderConfig(draft: ExtendedLlmProviderConfigDraft): Promise<LlmConfiguration>;
  saveLlmModelRoutes(drafts: readonly LlmModelRouteDraft[]): Promise<LlmConfiguration>;
  fetchLlmProviderModels(providerId: LlmProviderId, refresh?: boolean): Promise<LlmProviderModels>;
  getChatGptAccountStatus(): Promise<ChatGptAccountStatus>;
  startChatGptLogin(): Promise<ChatGptLoginStart>;
  cancelChatGptLogin(loginId: string): Promise<boolean>;
  logoutChatGpt(): Promise<boolean>;
  setCredential(update: ExtendedAiCredentialUpdate): Promise<AiCredentialSummary>;
  deleteCredential(providerId: ExtendedCredentialProviderId): Promise<AiCredentialSummary>;
  previewTask(draft: AiTaskSpecDraft): Promise<AiTaskPreview>;
  startRun(draft: AiTaskSpecDraft): Promise<AiRun>;
  getRun(runId: string): Promise<AiRun>;
  getLatestRun(taskKind: string, scopeObjectId: string): Promise<AiRun | undefined>;
  cancelRun(runId: string): Promise<boolean>;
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
};

function unavailable(): never {
  throw new Error("AI provider 设置只在桌面应用中可用；浏览器预览不会保存凭据或调用外部服务。");
}

const browserRawProviders = providerDefaults.providers.some((provider) => provider.id === "gemini")
  ? providerDefaults.providers
  : [
      ...providerDefaults.providers,
      {
        id: "gemini",
        displayName: "Gemini API",
        authMode: "api-key",
        protocol: "openai-compatible",
        defaultBaseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
        modelKinds: ["text", "embedding", "vision"],
      },
    ];

const browserLlmConfiguration: LlmConfiguration = {
  providers: browserRawProviders.map((provider) => ({
    providerId: provider.id as LlmProviderId,
    displayName: provider.displayName,
    authMode: provider.authMode as "api-key" | "chatgpt-login",
    protocol: provider.protocol as "openai-compatible" | "codex-cli",
    modelKinds: provider.modelKinds as readonly LlmModelKind[],
    defaultBaseUrls: provider.defaultBaseUrls,
    baseUrl: provider.defaultBaseUrls[0] ?? "",
    usesDefaultBaseUrl: true,
    enabled: false,
    timeoutMs: provider.id === "openai" || provider.id === "gemini" ? 120_000 : 60_000,
    credentialConfigured: false,
  })),
  defaultModels: [
    { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text" },
    { routeKind: "default", routeId: "embedding", label: "Embedding 模型", modelKind: "embedding" },
    { routeKind: "default", routeId: "vision", label: "视觉模型", modelKind: "vision" },
  ],
  useCases: [
    { routeKind: "use_case", routeId: "selection_explanation", label: "解释所选内容", modelKind: "text" },
    { routeKind: "use_case", routeId: "source_profile_classification", label: "生成对象画像", modelKind: "text" },
    { routeKind: "use_case", routeId: "source_overview", label: "生成对象概览", modelKind: "vision" },
    { routeKind: "use_case", routeId: "source_reading_chat", label: "来源 AI 阅读对话", modelKind: "vision" },
    { routeKind: "use_case", routeId: "source_suggestions", label: "生成阅读建议", modelKind: "text" },
    { routeKind: "use_case", routeId: "reference_extraction", label: "提取参考条目", modelKind: "text" },
    { routeKind: "use_case", routeId: "matrix_synthesis", label: "多对象综合", modelKind: "text" },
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
  async getRun() { return unavailable(); },
  async getLatestRun() { return undefined; },
  async cancelRun() { return unavailable(); },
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
