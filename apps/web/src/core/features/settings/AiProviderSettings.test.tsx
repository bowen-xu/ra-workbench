/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LlmConfiguration, LlmModelDescriptor, LlmModelRouteDraft, LlmProviderId } from "@research-assistant/core/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AiAssistanceGateway, ExtendedLlmProviderConfigDraft } from "../../services/aiAssistanceGateway";
import { cacheLlmModels, readCachedLlmModels } from "../models/llmModelCatalogCache";
import { LLM_CONFIGURATION_CHANGED_EVENT, LLM_MODEL_CATALOG_CHANGED_EVENT } from "../models/llmConfigurationEvents";
import { providerReady } from "../models/llmRouteSelection";
import { AiProviderSettings } from "./AiProviderSettings";

const notifications = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("../../services/notifications", () => ({ notify: notifications }));
vi.mock("../../services/codexCatalogVersionGateway", () => ({codexCatalogVersionGateway: {
  getVersions: async () => ({runtimeVersion: "0.146.0", selectedVersion: "0.146.0", availableVersions: ["0.146.0"]}),
}}));

function configuration(configured: boolean): LlmConfiguration {
  return {
    providers: [{
      providerId: "deepseek", displayName: "DeepSeek", authMode: "api-key", protocol: "openai-compatible",
      modelKinds: ["text"], defaultBaseUrls: ["https://api.deepseek.com"],
      baseUrl: "https://api.deepseek.com", usesDefaultBaseUrl: true, enabled: false,
      timeoutMs: 60_000, credentialConfigured: configured,
      ...(configured ? { credentialMask: "••••1234" } : {}),
    }],
    defaultModels: [
      { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text" },
      { routeKind: "default", routeId: "embedding", label: "Embedding 模型", modelKind: "embedding" },
      { routeKind: "default", routeId: "vision", label: "视觉模型", modelKind: "vision" },
    ],
    useCases: [{ routeKind: "use_case", routeId: "source_overview", label: "生成论文概览", modelKind: "vision" }],
  };
}

function chatGptConfiguration(): LlmConfiguration {
  return {
    ...configuration(true),
    providers: [{
      providerId: "openai", displayName: "ChatGPT", authMode: "chatgpt-login", protocol: "codex-cli",
      modelKinds: ["text"], defaultBaseUrls: [], baseUrl: "", usesDefaultBaseUrl: false,
      enabled: true, timeoutMs: 120_000, credentialConfigured: true,
    }],
    defaultModels: [{
      routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text",
      selection: { providerId: "openai", modelId: "gpt-5.6-sol", reasoningEffort: "medium" },
    }],
  };
}

function button(label: string): HTMLButtonElement {
  const normalizedLabel = label.replace(/\s+/g, "");
  const match = [...document.body.querySelectorAll("button")]
    .find((item) => item.textContent?.replace(/\s+/g, "").includes(normalizedLabel));
  if (match === undefined) throw new Error(`missing button ${label}`);
  return match;
}

function installMemoryLocalStorage(): void {
  const values = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    } satisfies Storage,
  });
}

describe("floating AI API settings", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    installMemoryLocalStorage();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.querySelector(".api-settings-backdrop")?.remove();
  });

  it("saves a new key separately and replaces it with a masked summary", async () => {
    cacheLlmModels("deepseek", [{
      id: "stale-model", displayName: "Stale model", description: "", isDefault: true,
      supportedReasoningEfforts: [],
    }]);
    let configured = false;
    let enabled = false;
    const setCredential = vi.fn(async () => {
      configured = true;
      return { providerId: "deepseek" as const, configured: true, maskedValue: "••••1234" };
    });
    const saveLlmProviderConfig = vi.fn(async (draft: ExtendedLlmProviderConfigDraft) => {
      enabled = draft.enabled;
      const next = configuration(configured);
      return {
        ...next,
        providers: next.providers.map((provider) => ({ ...provider, enabled })),
      };
    });
    const gateway = {
      getLlmConfiguration: vi.fn(async () => {
        const next = configuration(configured);
        return {
          ...next,
          providers: next.providers.map((provider) => ({ ...provider, enabled })),
        };
      }),
      setCredential,
      saveLlmProviderConfig,
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const keyInput = document.body.querySelector<HTMLInputElement>('.api-key-control input[type="password"]');
    expect(keyInput).not.toBeNull();
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setValue?.call(keyInput, "sk-secret-1234");
      keyInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const reveal = document.body.querySelector<HTMLButtonElement>('button[aria-label="显示 API key"]');
    expect(reveal?.disabled).toBe(false);
    await act(async () => reveal?.click());
    expect(keyInput?.type).toBe("text");
    expect(keyInput?.value).toBe("sk-secret-1234");
    const mask = document.body.querySelector<HTMLButtonElement>('button[aria-label="隐藏 API key"]');
    await act(async () => mask?.click());
    expect(keyInput?.type).toBe("password");
    expect(keyInput?.value).toBe("sk-secret-1234");
    await act(async () => button("保存 Provider").click());

    expect(setCredential).toHaveBeenCalledWith({ providerId: "deepseek", apiKey: "sk-secret-1234" });
    expect(saveLlmProviderConfig).toHaveBeenCalledWith({
      providerId: "deepseek",
      enabled: true,
      baseUrl: "",
      timeoutMs: 60_000,
    });
    expect(document.body.textContent).not.toContain("sk-secret-1234");
    expect(document.body.querySelector<HTMLInputElement>(".api-key-control input")?.value).toBe("••••1234");
    expect(document.body.querySelector('button[aria-label="显示 API key"]')).toBeNull();
    expect(notifications.success).toHaveBeenCalledWith("API key 已保存并已启用 DeepSeek。");
    expect(document.body.querySelector(".api-provider-message")).toBeNull();
    expect(readCachedLlmModels("deepseek")).toBeUndefined();
  });

  it("closes with its accessible close control inside the shared modal", async () => {
    const onClose = vi.fn();
    const gateway = {
      getLlmConfiguration: vi.fn(async () => configuration(true)),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={onClose} />));
    await act(async () => undefined);
    const close = document.querySelector<HTMLButtonElement>('[aria-label="关闭 API 设置"]')!;
    expect(close.closest('[data-overlay-scope="modal"]')).not.toBeNull();
    await act(async () => close.click());
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("loads the native account catalog with compact ID-only options and left-aligned actions", async () => {
    const models = [{
      id: "gpt-5.6-sol", displayName: "GPT-5.6-Sol", description: "Frontier model",
      isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium"],
    }];
    const fetchLlmProviderModels = vi.fn(async () => ({ providerId: "openai", models }));
    const gateway = {
      getLlmConfiguration: vi.fn(async () => chatGptConfiguration()),
      getChatGptAccountStatus: vi.fn(async () => ({
        runtimeAvailable: true, configured: true, authType: "chatgpt", email: "reader@example.com",
      })),
      fetchLlmProviderModels,
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const panel = [...document.body.querySelectorAll<HTMLElement>(".api-provider-panel")]
      .find((candidate) => candidate.querySelector("h3")?.textContent === "ChatGPT");
    expect(panel?.textContent).toContain("1 个模型");
    const actions = [...(panel?.querySelectorAll<HTMLButtonElement>(".api-provider-actions button") ?? [])];
    expect(actions.map((action) => action.textContent?.trim())).toEqual(["退出登录", "刷新模型列表"]);
    expect(actions[0]?.classList.contains("danger-primary")).toBe(true);
    expect(panel?.textContent).toContain("仅用于登录与账号状态");
    const modelOption = document.body.querySelector<HTMLOptionElement>('datalist option[value="gpt-5.6-sol"]');
    expect(modelOption?.textContent).toBe("");
    const routeRow = document.body.querySelector<HTMLElement>(".api-route-row-reasoning");
    expect(routeRow?.querySelectorAll(":scope > select, :scope > input")).toHaveLength(3);
    expect(fetchLlmProviderModels).toHaveBeenCalledWith("openai");
  });

  it("shows an honest loading state while checking the ChatGPT runtime", async () => {
    let finish!: (status: {
      runtimeAvailable: boolean;
      configured: boolean;
      authType: string;
    }) => void;
    const pending = new Promise<{ runtimeAvailable: boolean; configured: boolean; authType: string }>((resolve) => {
      finish = resolve;
    });
    const gateway = {
      getLlmConfiguration: vi.fn(async () => chatGptConfiguration()),
      getChatGptAccountStatus: vi.fn(() => pending),
      fetchLlmProviderModels: vi.fn(async () => ({ providerId: "openai", models: [] })),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const panel = [...document.body.querySelectorAll<HTMLElement>(".api-provider-panel")]
      .find((candidate) => candidate.querySelector("h3")?.textContent === "ChatGPT");
    expect(panel?.textContent).toContain("检查中");
    expect(panel?.textContent).toContain("正在检查账号状态");
    expect(panel?.textContent).not.toContain("ChatGPT 登录服务暂不可用");
    expect(panel?.querySelector<HTMLButtonElement>(".api-provider-actions button")?.disabled).toBe(true);

    await act(async () => finish({ runtimeAvailable: true, configured: true, authType: "chatgpt" }));
    expect(panel?.textContent).toContain("已登录");
    expect(panel?.textContent).not.toContain("正在检查账号状态");
  });

  it("offers login when the remembered account has no usable managed credential", async () => {
    const startChatGptLogin = vi.fn();
    const gateway = {
      getLlmConfiguration: vi.fn(async () => chatGptConfiguration()),
      getChatGptAccountStatus: vi.fn(async () => ({
        runtimeAvailable: true, configured: false, authType: "chatgpt", email: "remembered@example.com",
      })),
      startChatGptLogin,
      fetchLlmProviderModels: vi.fn(),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const panel = [...document.body.querySelectorAll<HTMLElement>(".api-provider-panel")]
      .find((candidate) => candidate.querySelector("h3")?.textContent === "ChatGPT");
    expect(panel?.textContent).toContain("未登录");
    expect(panel?.textContent).toContain("remembered@example.com");
    expect(panel?.querySelector(".api-provider-actions button")?.textContent).toContain("登录 OpenAI / ChatGPT");
    expect(panel?.textContent).not.toContain("退出登录");
  });

  it("forces native ChatGPT refresh and leaves account caching to the native boundary", async () => {
    cacheLlmModels("openai", [{
      id: "old-model", displayName: "Old model", description: "", isDefault: true,
      supportedReasoningEfforts: [],
    }]);
    let loggedIn = true;
    const gateway = {
      getLlmConfiguration: vi.fn(async () => chatGptConfiguration()),
      getChatGptAccountStatus: vi.fn(async () => ({
        runtimeAvailable: true, configured: loggedIn, authType: loggedIn ? "chatgpt" : undefined,
      })),
      fetchLlmProviderModels: vi.fn(async () => ({
        providerId: "openai" as const,
        models: [{
          id: "new-model", displayName: "New model", description: "", isDefault: true,
          supportedReasoningEfforts: [],
        }],
      })),
      logoutChatGpt: vi.fn(async () => { loggedIn = false; }),
    } as unknown as AiAssistanceGateway;
    Object.defineProperty(window, "confirm", { configurable: true, value: vi.fn(() => true) });

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);
    const changed = vi.fn();
    window.addEventListener(LLM_CONFIGURATION_CHANGED_EVENT, changed, { once: true });
    await act(async () => button("刷新模型列表").click());
    expect(gateway.fetchLlmProviderModels).toHaveBeenCalledWith("openai", true);
    expect(changed).toHaveBeenCalledOnce();
    expect(readCachedLlmModels("openai")).toBeUndefined();

    await act(async () => button("退出登录").click());
    expect(gateway.logoutChatGpt).toHaveBeenCalledOnce();
    expect(readCachedLlmModels("openai")).toBeUndefined();
  });

  it("marks disabled route providers and blocks saving them as defaults", async () => {
    const qwenDisabled: LlmConfiguration = {
      ...configuration(true),
      providers: [
        {
          providerId: "qwen", displayName: "Qwen", authMode: "api-key", protocol: "openai-compatible",
          modelKinds: ["text", "embedding", "vision"], defaultBaseUrls: ["https://dashscope.aliyuncs.com/compatible-mode/v1"],
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", usesDefaultBaseUrl: true,
          enabled: false, timeoutMs: 60_000, credentialConfigured: true, credentialMask: "••••itJn",
        },
        {
          providerId: "openai", displayName: "ChatGPT / Codex", authMode: "chatgpt-login", protocol: "codex-cli",
          modelKinds: ["text", "vision"], defaultBaseUrls: [], baseUrl: "", usesDefaultBaseUrl: true,
          enabled: true, timeoutMs: 120_000, credentialConfigured: true,
        },
      ],
      defaultModels: [
        { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text" },
        { routeKind: "default", routeId: "embedding", label: "Embedding 模型", modelKind: "embedding" },
        {
          routeKind: "default", routeId: "vision", label: "视觉模型", modelKind: "vision",
          selection: { providerId: "qwen", modelId: "qwen3-vl-flash-2026-01-22" },
        },
      ],
      useCases: [],
    };
    const saveLlmModelRoutes = vi.fn(async (_drafts: readonly LlmModelRouteDraft[]) => qwenDisabled);
    const gateway = {
      getLlmConfiguration: vi.fn(async () => qwenDisabled),
      getChatGptAccountStatus: vi.fn(async () => ({
        runtimeAvailable: true, configured: true, authType: "chatgpt",
      })),
      saveLlmModelRoutes,
      fetchLlmProviderModels: vi.fn(async () => ({ providerId: "openai", models: [] })),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const option = [...document.body.querySelectorAll<HTMLOptionElement>("option")]
      .find((candidate) => candidate.textContent === "Qwen（未启用）");
    expect(option?.disabled).toBe(true);
    expect(document.body.querySelector<HTMLInputElement>('input[aria-label="视觉模型 模型"]')?.disabled).toBe(true);

    await act(async () => button("保存分配").click());

    expect(saveLlmModelRoutes).not.toHaveBeenCalled();
    expect(notifications.error).toHaveBeenCalledWith("请先启用 Qwen 并确认凭据可用，再保存“视觉模型”。");
  });

  it("uses the shared warning when refresh falls back to the account cache", async () => {
    const gateway = {
      getLlmConfiguration: vi.fn(async () => chatGptConfiguration()),
      getChatGptAccountStatus: vi.fn(async () => ({ runtimeAvailable: true, configured: true, authType: "chatgpt" })),
      fetchLlmProviderModels: vi.fn(async () => ({ providerId: "openai", models: [], catalog: { source: "cache", stale: true, fetchedAt: 123 } })),
    } as unknown as AiAssistanceGateway;
    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => button("刷新模型列表").click());
    expect(gateway.fetchLlmProviderModels).toHaveBeenCalledWith("openai", true);
    expect(notifications.warning).toHaveBeenCalledWith("暂时无法刷新，正在使用该账号上次成功获取的模型目录。");
    expect(notifications.success).not.toHaveBeenCalled();
  });

  it("renders OpenAI API-Key Responses configuration without adding extra providers", async () => {
    const openAiApiKeyResponses: LlmConfiguration = {
      ...configuration(true),
      providers: [{
        providerId: "openai",
        displayName: "OpenAI / ChatGPT",
        authMode: "api-key",
        protocol: "openai-responses",
        modelKinds: ["text", "vision"],
        defaultBaseUrls: ["https://api.openai.com/v1"],
        baseUrl: "https://api.openai.com/v1",
        usesDefaultBaseUrl: true,
        enabled: true,
        timeoutMs: 60_000,
        credentialConfigured: true,
        credentialMask: "••••5678",
      }],
    };
    const saveLlmProviderConfig = vi.fn(async () => openAiApiKeyResponses);
    const gateway = {
      getLlmConfiguration: vi.fn(async () => openAiApiKeyResponses),
      saveLlmProviderConfig,
      setCredential: vi.fn(),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const panels = [...document.body.querySelectorAll<HTMLElement>(".api-provider-panel")];
    expect(panels).toHaveLength(1);
    expect(panels[0]?.textContent).toContain("OpenAI / ChatGPT");
    expect(panels[0]?.querySelector<HTMLInputElement>(".api-key-control input")?.value).toBe("••••5678");
    await act(async () => button("保存 Provider").click());
    expect(saveLlmProviderConfig).toHaveBeenCalledWith({
      providerId: "openai",
      enabled: true,
      baseUrl: "",
      timeoutMs: 60_000,
      authMode: "api-key",
      protocol: "openai-responses",
    });
  });

  it("shows model-specific Gemini reasoning options without a 'none' default fallback and hides effort on non-thinking models", async () => {
    cacheLlmModels("gemini" as LlmConfiguration["providers"][number]["providerId"], [
      {
        id: "gemini-4-hydrogen",
        displayName: "Gemini 4 Hydrogen",
        description: "",
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "gemini-3.5-transcribe",
        displayName: "Gemini 3.5 Transcribe",
        description: "",
        isDefault: false,
        supportedReasoningEfforts: [],
      },
    ]);
    const geminiConfig: LlmConfiguration = {
      providers: [{
        providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"],
        displayName: "Gemini API",
        authMode: "api-key",
        protocol: "openai-compatible",
        modelKinds: ["text", "embedding", "vision"],
        defaultBaseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        usesDefaultBaseUrl: true,
        enabled: true,
        timeoutMs: 120_000,
        credentialConfigured: true,
        credentialMask: "••••9999",
      }],
      defaultModels: [
        {
          routeKind: "default",
          routeId: "text",
          label: "文本模型",
          modelKind: "text",
          selection: { providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"], modelId: "gemini-4-hydrogen", reasoningEffort: "medium" },
        },
        {
          routeKind: "default",
          routeId: "vision",
          label: "视觉模型",
          modelKind: "vision",
          selection: { providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"], modelId: "gemini-3.5-transcribe" },
        },
      ],
      useCases: [],
    };
    const gateway = {
      getLlmConfiguration: vi.fn(async () => geminiConfig),
      fetchLlmProviderModels: vi.fn(),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const textEffortSelect = document.body.querySelector<HTMLSelectElement>('select[aria-label="文本模型 推理强度"]');
    expect(textEffortSelect).not.toBeNull();
    const values = [...(textEffortSelect?.querySelectorAll("option") ?? [])].map((opt) => opt.value);
    expect(values).toEqual(["", "low", "medium", "high", "xhigh"]);
    expect(document.body.querySelector('select[aria-label="视觉模型 推理强度"]')).toBeNull();
  });

  it("auto-enables a previously saved disabled Gemini provider on model refresh and broadcasts both config and catalog updates", async () => {
    const geminiId = "gemini" as LlmProviderId;
    const geminiModels: readonly LlmModelDescriptor[] = [
      {
        id: "gemini-4-hydrogen",
        displayName: "Gemini 4 Hydrogen",
        description: "",
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
      },
      {
        id: "gemini-2.5-pro",
        displayName: "Gemini 2.5 Pro",
        description: "",
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["low", "medium", "high"],
      },
    ];
    let geminiEnabled = false;
    const makeConfig = (): LlmConfiguration => ({
      providers: [{
        providerId: geminiId,
        displayName: "Gemini API",
        authMode: "api-key",
        protocol: "openai-compatible",
        modelKinds: ["text", "embedding", "vision"],
        defaultBaseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        usesDefaultBaseUrl: true,
        enabled: geminiEnabled,
        timeoutMs: 120_000,
        credentialConfigured: true,
        credentialMask: "••••4321",
      }],
      defaultModels: [
        { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text" },
      ],
      useCases: [],
    });
    const saveLlmProviderConfig = vi.fn(async (draft: ExtendedLlmProviderConfigDraft) => {
      geminiEnabled = draft.enabled;
      return makeConfig();
    });
    const fetchLlmProviderModels = vi.fn(async () => ({
      providerId: geminiId,
      models: geminiModels,
    }));
    const gateway = {
      getLlmConfiguration: vi.fn(async () => makeConfig()),
      saveLlmProviderConfig,
      fetchLlmProviderModels,
    } as unknown as AiAssistanceGateway;

    const configChanged = vi.fn();
    const catalogChanged = vi.fn();
    window.addEventListener(LLM_CONFIGURATION_CHANGED_EVENT, configChanged);
    window.addEventListener(LLM_MODEL_CATALOG_CHANGED_EVENT, catalogChanged);
    try {
      await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
      await act(async () => undefined);

      expect(providerReady((await gateway.getLlmConfiguration()).providers[0]!)).toBe(false);

      await act(async () => button("刷新模型列表").click());

      expect(fetchLlmProviderModels).toHaveBeenCalledWith("gemini", true);
      expect(saveLlmProviderConfig).toHaveBeenCalledWith({
        providerId: "gemini",
        enabled: true,
        baseUrl: "",
        timeoutMs: 120_000,
      });
      expect(configChanged).toHaveBeenCalledOnce();
      expect(catalogChanged).toHaveBeenCalledOnce();
      expect(readCachedLlmModels(geminiId)).toEqual(geminiModels);
      expect(notifications.success).toHaveBeenCalledWith("已刷新 2 个模型，并已启用 Gemini API。");

      // Simulate restart: persisted config + cached models both report Gemini as ready & populated.
      const afterRestartConfig = await gateway.getLlmConfiguration();
      expect(providerReady(afterRestartConfig.providers[0]!)).toBe(true);
      expect(readCachedLlmModels(geminiId)?.map((model) => model.id)).toEqual([
        "gemini-4-hydrogen",
        "gemini-2.5-pro",
      ]);
    } finally {
      window.removeEventListener(LLM_CONFIGURATION_CHANGED_EVENT, configChanged);
      window.removeEventListener(LLM_MODEL_CATALOG_CHANGED_EVENT, catalogChanged);
    }
  });

  it("broadcasts configuration change when refreshing an already-enabled API-key provider and preserves explicit disable on edit", async () => {
    const geminiId = "gemini" as LlmProviderId;
    const geminiModels: readonly LlmModelDescriptor[] = [
      {
        id: "gemini-2.5-flash",
        displayName: "Gemini 2.5 Flash",
        description: "",
        isDefault: false,
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["none", "low", "medium", "high"],
      },
    ];
    let geminiEnabled = true;
    const makeConfig = (): LlmConfiguration => ({
      providers: [{
        providerId: geminiId,
        displayName: "Gemini API",
        authMode: "api-key",
        protocol: "openai-compatible",
        modelKinds: ["text", "embedding", "vision"],
        defaultBaseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        usesDefaultBaseUrl: true,
        enabled: geminiEnabled,
        timeoutMs: 120_000,
        credentialConfigured: true,
        credentialMask: "••••4321",
      }],
      defaultModels: [
        { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text" },
      ],
      useCases: [],
    });
    const saveLlmProviderConfig = vi.fn(async (draft: ExtendedLlmProviderConfigDraft) => {
      geminiEnabled = draft.enabled;
      return makeConfig();
    });
    const gateway = {
      getLlmConfiguration: vi.fn(async () => makeConfig()),
      saveLlmProviderConfig,
      fetchLlmProviderModels: vi.fn(async () => ({ providerId: geminiId, models: geminiModels })),
    } as unknown as AiAssistanceGateway;

    const configChanged = vi.fn();
    window.addEventListener(LLM_CONFIGURATION_CHANGED_EVENT, configChanged);
    try {
      await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
      await act(async () => undefined);

      await act(async () => button("刷新模型列表").click());
      expect(saveLlmProviderConfig).not.toHaveBeenCalled();
      expect(configChanged).toHaveBeenCalledOnce();
      expect(notifications.success).toHaveBeenCalledWith("已刷新 1 个模型。");

      // Explicitly disable via switch, then click "保存 Provider" — must remain disabled.
      const toggle = document.body.querySelector<HTMLInputElement>('input[role="switch"]')!;
      await act(async () => toggle.click());
      expect(geminiEnabled).toBe(false);

      await act(async () => button("保存 Provider").click());
      expect(saveLlmProviderConfig).toHaveBeenLastCalledWith({
        providerId: "gemini",
        enabled: false,
        baseUrl: "",
        timeoutMs: 120_000,
      });
    } finally {
      window.removeEventListener(LLM_CONFIGURATION_CHANGED_EVENT, configChanged);
    }
  });

  it("rolls back the enable toggle if persisting the switch state fails", async () => {
    const gateway = {
      getLlmConfiguration: vi.fn(async () => configuration(true)),
      saveLlmProviderConfig: vi.fn(async () => {
        throw new Error("SQLite busy");
      }),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />));
    await act(async () => undefined);

    const toggle = document.body.querySelector<HTMLInputElement>('input[role="switch"]')!;
    expect(toggle.checked).toBe(false);

    await act(async () => toggle.click());
    expect(toggle.checked).toBe(false);
    expect(notifications.error).toHaveBeenCalledWith("SQLite busy");
  });
});
