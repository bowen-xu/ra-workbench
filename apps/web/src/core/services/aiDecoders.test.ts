import { describe, expect, it } from "vitest";

import {
  decodeAiCredentialSummary,
  decodeAiRun,
  decodeAiTaskPreview,
  decodeLlmConfiguration,
  decodeLlmProviderModels,
} from "./aiDecoders";

describe("AI IPC decoders", () => {
  it("decodes model context-window snapshots", () => {
    expect(decodeLlmProviderModels({
      providerId: "qwen",
      models: [{
        id: "qwen-vl", displayName: "Qwen VL", description: "", isDefault: true,
        supportedReasoningEfforts: [], contextWindowTokens: 262_144,
        contextWindowSource: "models_dev",
      }],
    })?.models[0]?.contextWindowTokens).toBe(262_144);
  });

  it("retains catalog provenance and rejects malformed freshness metadata", () => {
    const model = { id: "fixture", displayName: "Fixture", description: "", isDefault: true, supportedReasoningEfforts: [] };
    const decode = (catalog: unknown) => decodeLlmProviderModels({ providerId: "openai", models: [model], catalog });
    const catalog = { source: "cache", stale: true, fetchedAt: 1234 };
    expect(decode(catalog)?.catalog).toEqual(catalog);
    expect(decode({ ...catalog, source: "unknown" })).toBeUndefined();
    expect(decode({ ...catalog, stale: "false" })).toBeUndefined();
    expect(decode({ ...catalog, fetchedAt: -1 })).toBeUndefined();
  });

  it("rejects malformed provider data instead of trusting TypeScript shapes", () => {
    expect(decodeAiCredentialSummary({ providerId: "unknown", configured: true }))
      .toBeUndefined();
  });

  it("preserves the native Fast capability and rejects malformed capability values", () => {
    const model = { id: "gpt-5.6-terra", displayName: "GPT-5.6-Terra", description: "", isDefault: true, supportedReasoningEfforts: ["medium"] };
    const decode = (supportsFastMode: unknown) => decodeLlmProviderModels({ providerId: "openai", models: [{ ...model, supportsFastMode }] });
    expect(decode(true)?.models[0]?.supportsFastMode).toBe(true);
    expect(decode(false)?.models[0]?.supportsFastMode).toBe(false);
    expect(decode(undefined)?.models[0]?.supportsFastMode).toBeUndefined();
    expect(decode("true")).toBeUndefined();
    expect(decode(null)).toBeUndefined();
  });

  it("rejects an API key field at the credential summary boundary", () => {
    const decoded = decodeAiCredentialSummary({
      providerId: "deepseek",
      configured: true,
      maskedValue: "••••-cret",
      apiKey: "must-not-cross-this-boundary",
    });
    expect(decoded).toBeUndefined();
  });

  it("decodes provider-level model configuration without exposing credentials", () => {
    const value = {
      providers: [{
        providerId: "qwen", displayName: "Qwen", authMode: "api-key", protocol: "openai-compatible",
        modelKinds: ["text", "embedding", "vision"],
        defaultBaseUrls: ["https://example.aliyuncs.com/compatible-mode/v1"],
        baseUrl: "https://example.aliyuncs.com/compatible-mode/v1",
        usesDefaultBaseUrl: true, enabled: false, timeoutMs: 60_000,
        credentialConfigured: true, credentialMask: "••••1234",
      }],
      defaultModels: [{
        routeKind: "default", routeId: "embedding", label: "Embedding 模型",
        modelKind: "embedding", selection: { providerId: "qwen", modelId: "text-embedding-v4" },
      }],
      useCases: [],
    };
    expect(decodeLlmConfiguration(value)?.providers[0]?.providerId).toBe("qwen");
    expect(decodeLlmConfiguration({ ...value, providers: [{ ...value.providers[0], apiKey: "secret" }] }))
      .toBeUndefined();
  });

  it("rejects unknown run and stage statuses", () => {
    const base = {
      id: "run", taskKind: "provider_diagnostic", status: "queued", providerId: "fixture-generation",
      modelId: "fixture-v1", pipelineVersion: "v1", promptVersion: "v1", outputSchemaVersion: 1,
      userGoal: "", scopeHash: "a".repeat(64), inputItemCount: 0, maxInputTokens: 128,
      maxOutputTokens: 64, timeoutMs: 5000, cancelRequested: false, createdAt: "now", updatedAt: "now",
      scopeItems: [], stages: [],
    };
    expect(decodeAiRun(base)?.status).toBe("queued");
    expect(decodeAiRun(base)).not.toHaveProperty("sharedConversationId");
    expect(decodeAiRun({
      ...base,
      sharedConversationId: "conversation",
      sharedRequestId: "request",
      sharedTurnId: "turn",
      sharedTurnOutcome: "completed",
      sharedCandidateId: "candidate",
      sharedTerminalStatus: "needs_review",
    })).toMatchObject({
      sharedConversationId: "conversation",
      sharedRequestId: "request",
      sharedTurnId: "turn",
      sharedTurnOutcome: "completed",
      sharedCandidateId: "candidate",
      sharedTerminalStatus: "needs_review",
    });
    expect(decodeAiRun({ ...base, sharedTurnOutcome: "invented" })).toBeUndefined();
    expect(decodeAiRun({ ...base, status: "secret_success" })).toBeUndefined();
    expect(decodeAiRun({ ...base, inputTokens: "12" })).toBeUndefined();
    expect(decodeAiRun({ ...base, inputTokens: 12 })?.inputTokens).toBe(12);
    const retry = { candidateId: "candidate", baseRevision: 2, targetFields: ["limitation"] };
    expect(decodeAiRun({ ...base, taskKind: "custom_task", overviewRetry: retry })
      ?.overviewRetry?.targetFields).toEqual(["limitation"]);
    expect(decodeAiRun({ ...base, overviewRetry: { ...retry, targetFields: ["custom_evidence"] } })
      ?.overviewRetry?.targetFields).toEqual(["custom_evidence"]);
    expect(decodeAiRun({ ...base, overviewRetry: { ...retry, targetFields: ["invalid field"] } }))
      .toBeUndefined();
    expect(decodeAiRun({ ...base, overviewProfile: { selectionRevision: 2 } })).toBeDefined();
    expect(decodeAiRun({ ...base, overviewProfile: "invalid" })).toBeUndefined();
    expect(decodeAiRun({ ...base, suggestionCandidateKind: "custom_kind" })?.suggestionCandidateKind).toBe("custom_kind");
    expect(decodeAiRun({ ...base, suggestionCandidateKind: "" })).toBeUndefined();
    expect(decodeAiRun({ ...base, matrixSynthesisContext: { revision: 1 } })).toBeDefined();
    expect(decodeAiRun({ ...base, matrixSynthesisContext: "invalid" })).toBeUndefined();
  });

  it("decodes Gemini reasoning effort levels including minimal and xhigh", () => {
    const decoded = decodeLlmProviderModels({
      providerId: "gemini",
      models: [
        {
          id: "gemini-4-hydrogen",
          displayName: "Gemini 4 Hydrogen",
          description: "",
          isDefault: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
        },
        {
          id: "gemma-4-31b-it",
          displayName: "Gemma 4 31B IT",
          description: "",
          isDefault: false,
          defaultReasoningEffort: "high",
          supportedReasoningEfforts: ["minimal", "high"],
        },
      ],
    });
    expect(decoded?.models[0]?.defaultReasoningEffort).toBe("medium");
    expect(decoded?.models[0]?.supportedReasoningEfforts).toEqual(["low", "medium", "high", "xhigh"]);
    expect(decoded?.models[1]?.supportedReasoningEfforts).toEqual(["minimal", "high"]);
  });

  it("requires the exact outgoing evidence preview for preview tasks", () => {
    const preview = {
      taskKind: "custom_task", providerId: "fixture-generation", modelId: "fixture-v1",
      isCloud: false, scopeHash: "a".repeat(64), inputItemCount: 1, scopeItems: [],
      requiresCloudConsent: false,
      evidencePreview: [{
        citationKey: "ev-quote", anchorId: "anchor", ownerTitle: "Source",
        attachmentId: "attachment", contentSha256: "b".repeat(64), pageIndex: 2,
        quoteExact: "Exact quote", contextText: "Exact quote", relationKind: "direct_quote",
      }],
    };
    expect(decodeAiTaskPreview(preview)?.evidencePreview[0]?.quoteExact).toBe("Exact quote");
    expect(decodeAiTaskPreview({ ...preview, evidencePreview: undefined })).toBeUndefined();
    expect(decodeAiTaskPreview({ ...preview, overviewProfile: { selectionRevision: 1 } })).toBeDefined();
    expect(decodeAiTaskPreview({ ...preview, overviewProfile: 123 })).toBeUndefined();
    expect(decodeAiTaskPreview({ ...preview, suggestionCandidateKind: "custom_kind" })?.suggestionCandidateKind).toBe("custom_kind");
    expect(decodeAiTaskPreview({ ...preview, suggestionCandidateKind: "" })).toBeUndefined();
    expect(decodeAiTaskPreview({ ...preview, matrixSynthesisContext: { revision: 1 } })).toBeDefined();
    expect(decodeAiTaskPreview({ ...preview, matrixSynthesisContext: 123 })).toBeUndefined();
  });
});
