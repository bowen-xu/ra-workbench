/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LlmConfiguration, LlmModelDescriptor } from "@research-assistant/core/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AiAssistanceGateway } from "../../../services/aiAssistanceGateway";
import { selectAppStorage } from "../../../runtime/appStorage";
import { AgentModelControl } from "./AgentModelControl";

vi.mock("../../models/llmModelCatalogCache", () => ({
  cacheLlmModels: vi.fn(),
  readCachedLlmModels: vi.fn(() => undefined),
  readCachedLlmModelsEntry: vi.fn(() => undefined),
  isCachedLlmModelsFresh: vi.fn(() => false),
}));

const models: readonly LlmModelDescriptor[] = [
  { id: "gpt-5.6", displayName: "GPT-5.6", description: "", supportsFastMode: true, isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
  { id: "gpt-5.5", displayName: "GPT-5.5", description: "", supportsFastMode: true, isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
];

const configuration: LlmConfiguration = {
  providers: [{
    providerId: "openai",
    displayName: "ChatGPT / Codex",
    authMode: "chatgpt-login",
    protocol: "codex-cli",
    modelKinds: ["text", "vision"],
    defaultBaseUrls: [],
    baseUrl: "",
    usesDefaultBaseUrl: true,
    enabled: true,
    timeoutMs: 60_000,
    credentialConfigured: true,
  }],
  defaultModels: [{ routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text", selection: { providerId: "openai", modelId: "gpt-5.6", reasoningEffort: "medium" } }],
  useCases: [],
};

describe("AgentModelControl", () => {
  let container: HTMLDivElement;
  let root: Root;
  const storageValues = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() { return storageValues.size; },
    key: (index) => [...storageValues.keys()][index] ?? null,
    getItem: (key) => storageValues.get(key) ?? null,
    setItem: (key, value) => { storageValues.set(key, value); },
    removeItem: (key) => { storageValues.delete(key); },
    clear: () => { storageValues.clear(); },
  };

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    storageValues.clear();
    selectAppStorage(memoryStorage);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("loads the configured text model catalog and keeps selection local to the composer", async () => {
    const onSelection = vi.fn();
    const gateway = {
      getLlmConfiguration: vi.fn(async () => configuration),
      fetchLlmProviderModels: vi.fn(async () => ({ providerId: "openai" as const, models })),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="选择 AI 写作模型"]')!;
    expect(trigger.textContent).toContain("GPT-5.6Medium");
    expect(trigger.getAttribute("title")).toBeNull();
    expect(container.querySelector("select")).toBeNull();
    await act(async () => trigger.click());
    expect(document.querySelector('[aria-label="模型和推理强度"]')).not.toBeNull();
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="选择模型"]')!.click());
    const options = document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
    expect(options[0]?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      options[1]!.click();
    });
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.5", reasoningEffort: "medium" });

    expect(document.querySelector('[aria-label="可用模型"]')).toBeNull();
    await act(async () => trigger.click());
    const effort = document.querySelector<HTMLInputElement>('[aria-label="选择推理强度"]')!;
    await act(async () => {
      effort.value = "2";
      effort.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.5", reasoningEffort: "high" });
  });

  it("refreshes after shared model configuration changes", async () => {
    const onSelection = vi.fn();
    const refreshedModels: readonly LlmModelDescriptor[] = [
      { id: "gpt-5.7", displayName: "GPT-5.7", description: "", supportsFastMode: true, isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high"] },
    ];
    const updated: LlmConfiguration = {
      ...configuration,
      defaultModels: [{ routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text", selection: { providerId: "openai", modelId: "gpt-5.7", reasoningEffort: "high" } }],
    };
    const gateway = {
      getLlmConfiguration: vi.fn()
        .mockResolvedValueOnce(configuration)
        .mockResolvedValueOnce(updated),
      fetchLlmProviderModels: vi.fn()
        .mockResolvedValueOnce({ providerId: "openai" as const, models })
        .mockResolvedValueOnce({ providerId: "openai" as const, models: refreshedModels }),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    await act(async () => window.dispatchEvent(new Event("research-assistant:llm-configuration-changed")));
    expect(container.querySelector(".agent-model-picker-trigger")?.textContent).toBe("GPT-5.7High");
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.7", reasoningEffort: "high" });
  });
  it.each(["fast", "default", undefined] as const)("resets model and effort while preserving service tier %s", async (serviceTier) => {
    const onSelection = vi.fn();
    const gateway = {
      getLlmConfiguration: vi.fn(async () => configuration),
      fetchLlmProviderModels: vi.fn(async () => ({ providerId: "openai" as const, models })),
    };
    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection}
      selection={{ providerId: "openai", modelId: "gpt-5.5", reasoningEffort: "medium", ...(serviceTier === undefined ? {} : { serviceTier }) }} />));
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="恢复默认"]')!.click());
    const resetSelection = { providerId: "openai" as const, modelId: "gpt-5.6", reasoningEffort: "medium" as const,
      ...(serviceTier === undefined ? {} : { serviceTier }) };
    expect(onSelection).toHaveBeenLastCalledWith(resetSelection);
    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} selection={resetSelection} />));
    expect(document.querySelector<HTMLButtonElement>('[aria-label="恢复默认"]')?.disabled).toBe(true);
    expect(document.querySelector('[aria-label="Fast mode"]')?.getAttribute("aria-pressed")).toBe(String(serviceTier === "fast"));
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="选择模型"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.agent-model-picker-default')!.click());
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.6", reasoningEffort: "medium" });
    expect(document.querySelector('.agent-model-picker-popover')).toBeNull();
  });

  it("keeps disabled or unconfigured controls closed", async () => {
    const gateway = {
      getLlmConfiguration: vi.fn(async () => ({ providers: [], defaultModels: [], useCases: [] })),
      fetchLlmProviderModels: vi.fn(),
    };
    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={vi.fn()} />));
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    expect(trigger.disabled).toBe(true);
    await act(async () => trigger.click());
    expect(document.querySelector('.agent-model-picker-popover')).toBeNull();
  });
  it("toggles Fast mode independently of effort and closes only the model layer on Escape", async () => {
    const onSelection = vi.fn();
    const gateway = { getLlmConfiguration: vi.fn(async () => configuration), fetchLlmProviderModels: vi.fn(async () => ({ providerId: "openai" as const, models })) };
    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    const trigger = container.querySelector<HTMLButtonElement>("button")!;
    await act(async () => trigger.click());
    const fast = document.querySelector<HTMLButtonElement>('[aria-label="Fast mode"]')!;
    expect(fast.disabled).toBe(false);
    await act(async () => fast.click());
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.6", reasoningEffort: "medium", serviceTier: "fast" });
    expect(fast.getAttribute("aria-pressed")).toBe("true");
    await act(async () => fast.click());
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.6", reasoningEffort: "medium", serviceTier: "default" });
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="选择模型"]')!.click());
    await act(async () => document.querySelector('[role="menuitemradio"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[aria-label="可用模型"]')).toBeNull();
    expect(document.querySelector('[aria-label="模型和推理强度"]')).not.toBeNull();
  });
  it("opens the model list directly for other providers", async () => {
    const onSelection = vi.fn();
    const other: LlmConfiguration = { ...configuration, providers: configuration.providers.map(provider => ({ ...provider, providerId: "deepseek", authMode: "api-key", protocol: "openai-compatible" })),
      defaultModels: [{ ...configuration.defaultModels[0]!, selection: { providerId: "deepseek", modelId: "deepseek-v4-pro" } }] };
    const gateway = { getLlmConfiguration: vi.fn(async () => other), fetchLlmProviderModels: vi.fn(async () => ({ providerId: "deepseek" as const, models: [{ id: "deepseek-v4-pro", displayName: "DeepSeek", description: "", isDefault: true, supportedReasoningEfforts: [] }] })) };
    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
    expect(document.querySelector('[aria-label="可用模型"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Fast mode"]')).toBeNull();
  });

  it("lists all enabled providers in the chat model picker so users can switch between GPT and Gemini API directly", async () => {
    const onSelection = vi.fn();
    const multiProviderConfig: LlmConfiguration = {
      providers: [
        ...configuration.providers,
        {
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
        },
      ],
      defaultModels: configuration.defaultModels,
      useCases: [],
    };
    const geminiModels: readonly LlmModelDescriptor[] = [
      { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
      { id: "gemini-4-carbon", displayName: "Gemini 4 Carbon", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
    ];
    const gateway = {
      getLlmConfiguration: vi.fn(async () => multiProviderConfig),
      fetchLlmProviderModels: vi.fn(async (providerId: string) =>
        providerId === "gemini"
          ? { providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"], models: geminiModels }
          : { providerId: "openai" as const, models }),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="选择 AI 写作模型"]')!;
    await act(async () => trigger.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="选择模型"]')!.click());

    const groupLabels = [...document.querySelectorAll(".agent-model-picker-group-label")].map((el) => el.textContent);
    expect(groupLabels).toEqual(["ChatGPT / Codex", "Gemini API"]);

    const optionTexts = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map((el) => el.textContent);
    expect(optionTexts).toContain("Gemini 4 Hydrogen");
    expect(optionTexts).toContain("Gemini 4 Carbon");

    const geminiBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((el) => el.textContent === "Gemini 4 Hydrogen")!;
    await act(async () => geminiBtn.click());
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-4-hydrogen", reasoningEffort: "medium" });
    expect(trigger.textContent).toContain("Gemini 4 HydrogenMedium");

    await act(async () => trigger.click());
    const slider = document.querySelector<HTMLInputElement>('[aria-label="选择推理强度"]')!;
    expect(slider.max).toBe("3");
    expect(slider.value).toBe("1");
    expect(slider.getAttribute("aria-valuetext")).toBe("Medium");
    await act(async () => {
      slider.value = "3";
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-4-hydrogen", reasoningEffort: "xhigh" });
  });

  it("auto-repairs a stale persisted 'none' reasoningEffort on Gemini 4 Hydrogen to its valid default and supports Gemma 4 Minimal/High", async () => {
    const onSelection = vi.fn();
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
      }],
      defaultModels: [{
        routeKind: "default",
        routeId: "text",
        label: "文本模型",
        modelKind: "text",
        selection: {
          providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"],
          modelId: "gemini-4-hydrogen",
          reasoningEffort: "none",
        },
      }],
      useCases: [],
    };
    const geminiModels: readonly LlmModelDescriptor[] = [
      { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
      { id: "gemma-4-31b-it", displayName: "Gemma 4 31B IT", description: "", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: ["minimal" as LlmModelDescriptor["supportedReasoningEfforts"][number], "high"] },
    ];
    const gateway = {
      getLlmConfiguration: vi.fn(async () => geminiConfig),
      fetchLlmProviderModels: vi.fn(async () => ({
        providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"],
        models: geminiModels,
      })),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-4-hydrogen", reasoningEffort: "medium" });
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="选择 AI 写作模型"]')!;
    expect(trigger.textContent).toContain("Gemini 4 HydrogenMedium");
    expect(trigger.textContent).not.toContain("None");

    await act(async () => trigger.click());
    expect(document.querySelector(".agent-model-picker-effort-value")?.textContent).toBe("Medium");
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="选择模型"]')!.click());
    const gemmaBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((el) => el.textContent === "Gemma 4 31B IT")!;
    await act(async () => gemmaBtn.click());
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemma-4-31b-it", reasoningEffort: "high" });

    await act(async () => trigger.click());
    const slider = document.querySelector<HTMLInputElement>('[aria-label="选择推理强度"]')!;
    expect(slider.max).toBe("1");
    expect(slider.getAttribute("aria-valuetext")).toBe("High");
    await act(async () => {
      slider.value = "0";
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemma-4-31b-it", reasoningEffort: "minimal" });
    expect(document.querySelector(".agent-model-picker-effort-value")?.textContent).toBe("Minimal");
  });

  it("remembers the last-used model for new conversations and restores each old conversation's own model", async () => {
    const onSelection = vi.fn();
    const multiProviderConfig: LlmConfiguration = {
      providers: [
        ...configuration.providers,
        {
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
        },
      ],
      defaultModels: configuration.defaultModels,
      useCases: [],
    };
    const geminiModels: readonly LlmModelDescriptor[] = [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
    ];
    const gateway = {
      getLlmConfiguration: vi.fn(async () => multiProviderConfig),
      fetchLlmProviderModels: vi.fn(async (providerId: string) =>
        providerId === "gemini"
          ? { providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"], models: geminiModels }
          : { providerId: "openai" as const, models }),
    } as unknown as AiAssistanceGateway;

    // 1. In conv-a, switch to Gemini 2.5 Pro
    await act(async () => root.render(
      <AgentModelControl disabled={false} gateway={gateway} conversationId="conv-a" persistSelection onSelection={onSelection} />,
    ));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择 AI 写作模型"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="选择模型"]')!.click());
    const geminiBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find((el) => el.textContent === "Gemini 2.5 Pro")!;
    await act(async () => geminiBtn.click());
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-2.5-pro", reasoningEffort: "medium" });

    // 2. Open a brand-new pending conversation (conv-new) -> automatically inherits last-used Gemini 2.5 Pro instead of fixed GPT default
    await act(async () => root.render(
      <AgentModelControl disabled={false} gateway={gateway} conversationId="conv-new" conversationPending persistSelection onSelection={onSelection} />,
    ));
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-2.5-pro", reasoningEffort: "medium" });

    // 3. Open an older historical conversation (conv-legacy) whose last turn used gpt-5.5 -> automatically restores gpt-5.5
    await act(async () => root.render(
      <AgentModelControl
        disabled={false}
        gateway={gateway}
        conversationId="conv-legacy"
        conversationLastModel={{ providerId: "openai", modelId: "gpt-5.5" }}
        persistSelection
        onSelection={onSelection}
      />,
    ));
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.5" });

    // 4. Switch back to conv-a -> automatically restores conv-a's Gemini 2.5 Pro
    await act(async () => root.render(
      <AgentModelControl disabled={false} gateway={gateway} conversationId="conv-a" persistSelection onSelection={onSelection} />,
    ));
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-2.5-pro", reasoningEffort: "medium" });
  });

  it("repairs a historical conversation's stale 'none' effort without overwriting a different valid global last-used model", async () => {
    const onSelection = vi.fn();
    const multiProviderConfig: LlmConfiguration = {
      providers: [
        ...configuration.providers,
        {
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
        },
      ],
      defaultModels: configuration.defaultModels,
      useCases: [],
    };
    const geminiModels: readonly LlmModelDescriptor[] = [
      { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
    ];
    const gateway = {
      getLlmConfiguration: vi.fn(async () => multiProviderConfig),
      fetchLlmProviderModels: vi.fn(async (providerId: string) =>
        providerId === "gemini"
          ? { providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"], models: geminiModels }
          : { providerId: "openai" as const, models }),
    } as unknown as AiAssistanceGateway;

    // 1. User's current global last-used model is GPT-5.6 High (set via conv-current)
    await act(async () => root.render(
      <AgentModelControl disabled={false} gateway={gateway} conversationId="conv-current" persistSelection onSelection={onSelection} />,
    ));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择 AI 写作模型"]')!.click());
    const slider = document.querySelector<HTMLInputElement>('[aria-label="选择推理强度"]')!;
    await act(async () => {
      slider.value = "2";
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.6", reasoningEffort: "high" });

    // 2. User opens an old historical conversation (conv-stale) whose last turn had stale Gemini 4 Hydrogen + "none"
    await act(async () => root.render(
      <AgentModelControl
        disabled={false}
        gateway={gateway}
        conversationId="conv-stale"
        conversationLastModel={{
          providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"],
          modelId: "gemini-4-hydrogen",
          reasoningEffort: "none",
        }}
        persistSelection
        onSelection={onSelection}
      />,
    ));
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-4-hydrogen", reasoningEffort: "medium" });

    // 3. User opens a brand-new conversation -> global last-used GPT-5.6 High must remain intact!
    await act(async () => root.render(
      <AgentModelControl disabled={false} gateway={gateway} conversationId="conv-fresh" conversationPending persistSelection onSelection={onSelection} />,
    ));
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "openai", modelId: "gpt-5.6", reasoningEffort: "high" });
  });

  it("renders a Rhea searchbox without native type=search, matches provider names, clears cleanly, and shows empty state", async () => {
    const onSelection = vi.fn();
    const multiProviderConfig: LlmConfiguration = {
      providers: [
        ...configuration.providers,
        {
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
        },
      ],
      defaultModels: configuration.defaultModels,
      useCases: [],
    };
    const geminiModels: readonly LlmModelDescriptor[] = [
      { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
      { id: "gemma-4-31b-it", displayName: "Gemma 4 31B IT", description: "", isDefault: false, defaultReasoningEffort: "high", supportedReasoningEfforts: ["minimal" as LlmModelDescriptor["supportedReasoningEfforts"][number], "high"] },
    ];
    const gateway = {
      getLlmConfiguration: vi.fn(async () => multiProviderConfig),
      fetchLlmProviderModels: vi.fn(async (providerId: string) =>
        providerId === "gemini"
          ? { providerId: "gemini" as LlmConfiguration["providers"][number]["providerId"], models: geminiModels }
          : { providerId: "openai" as const, models }),
    } as unknown as AiAssistanceGateway;

    await act(async () => root.render(<AgentModelControl disabled={false} gateway={gateway} onSelection={onSelection} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="选择 AI 写作模型"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="选择模型"]')!.click());

    // Must use shadcn InputGroupInput type="text" (role="searchbox") — never native type="search"
    expect(document.querySelector('input[type="search"]')).toBeNull();
    const searchInput = document.querySelector<HTMLInputElement>('input[role="searchbox"][aria-label="搜索模型"]')!;
    expect(searchInput).not.toBeNull();
    expect(searchInput.type).toBe("text");
    expect(document.querySelector('[aria-label="清除搜索"]')).toBeNull();

    // Independent non-scrolling header + scrollable viewport container
    expect(document.querySelector(".agent-model-picker-header")).not.toBeNull();
    expect(document.querySelector(".agent-model-picker-scroll-viewport")).not.toBeNull();

    const setInputValue = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(searchInput, value);
      searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // Searching "gemini" matches both Gemini model and Gemma under Gemini API group
    await act(async () => setInputValue("gemini"));
    expect(document.querySelector('[aria-label="清除搜索"]')).not.toBeNull();
    const matchedTexts = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].map((el) => el.textContent);
    expect(matchedTexts).toEqual(["Gemini 2.5 Pro", "Gemma 4 31B IT"]);

    // Escape in non-empty searchbox clears query instead of closing the popover
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(searchInput.value).toBe("");
    expect(document.querySelector('[aria-label="可用模型"]')).not.toBeNull();

    // Non-matching search renders empty state with quick clear action
    await act(async () => setInputValue("definitely-not-a-model"));
    expect(document.querySelector('[data-slot="empty"]')?.textContent).toContain("未找到匹配的模型");
    const clearBtn = document.querySelector<HTMLButtonElement>('[aria-label="清除搜索"]')!;
    await act(async () => clearBtn.click());
    expect(searchInput.value).toBe("");
    expect(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]').length).toBe(4);

    // Pressing Enter in filtered searchbox selects the first matching model
    await act(async () => setInputValue("gemini-2.5"));
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSelection).toHaveBeenLastCalledWith({ providerId: "gemini", modelId: "gemini-2.5-pro", reasoningEffort: "medium" });
  });

});
