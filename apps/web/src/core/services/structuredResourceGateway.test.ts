// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { StructuredResource, StructuredWriteResult } from "@research-assistant/core/structured-resources";
import { selectAppRuntime } from "../runtime/appRuntime";
import { getStructuredResourceGateway, structuredWriteValidationDiagnostic, type StructuredResourceGateway } from "./structuredResourceGateway";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
  vi.clearAllMocks();
});

function desktopRuntime(hostPorts?: Record<string, object>) {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
  };
  selectAppRuntime({ mode: "desktop", storage, gateways: {}, ...(hostPorts ? { hostPorts } : {}), dispose() {} });
}

it("degrades cleanly when no source.structuredResources provider is installed", async () => {
  desktopRuntime();
  const gateway = getStructuredResourceGateway();
  await expect(gateway.list()).resolves.toEqual([]);
  await expect(gateway.importStartup({ presentations: [], contexts: [] })).resolves.toEqual({
    ownerIds: [],
    importedOwnerCount: 0,
    importedTemplateCount: 0,
  });
  await expect(gateway.get("missing")).rejects.toMatchObject({ code: "capability_unavailable" });
});

it("routes all structured resource operations through the optional source.structuredResources@1 provider", async () => {
  desktopRuntime();
  const sample: StructuredResource = {
    id: "res-1",
    kind: "readingTemplate",
    sourceUri: "source://agents/skills/edit-structured-resources/assets/reading/res-1.json",
    title: "测试模板",
    revision: 1,
    content: null,
    reviewBaseline: null,
    pendingFieldIds: [],
    reviewedFieldIds: [],
  };
  const provider: StructuredResourceGateway = {
    createTemplate: vi.fn(async () => sample),
    list: vi.fn(async () => [sample]),
    get: vi.fn(async () => sample),
    getSources: vi.fn(async () => []),
    getVersion: vi.fn(async () => sample),
    write: vi.fn(async () => ({
      status: "applied",
      resource: sample,
      errors: [],
      receipt: { requestId: "req-1", resourceId: "res-1", revision: 1, contentHash: "h" },
    })),
    review: vi.fn(async () => sample),
    restoreHistory: vi.fn(async () => sample),
    bindTemplate: vi.fn(async () => sample),
    importLegacy: vi.fn(async () => [sample]),
    importStartup: vi.fn(async () => ({ ownerIds: [], importedOwnerCount: 0, importedTemplateCount: 1 })),
  };
  desktopRuntime({ "source.structuredResources": provider });

  const gateway = getStructuredResourceGateway();
  await expect(gateway.list()).resolves.toEqual([sample]);
  await expect(gateway.createTemplate("测试模板", "req-create")).resolves.toEqual(sample);
  await expect(gateway.get("res-1")).resolves.toEqual(sample);
  await expect(gateway.importStartup({ presentations: [], contexts: [] })).resolves.toEqual({
    ownerIds: [],
    importedOwnerCount: 0,
    importedTemplateCount: 1,
  });
  expect(provider.list).toHaveBeenCalledOnce();
  expect(provider.createTemplate).toHaveBeenCalledWith("测试模板", "req-create");
});

it("formats safe validationOrigin diagnostics only for invalid write results", () => {
  const resource: StructuredResource = {
    id: "res-1",
    kind: "readingTemplate",
    sourceUri: "source://agents/skills/edit-structured-resources/assets/reading/res-1.json",
    title: "模板",
    revision: 0,
    content: null,
    reviewBaseline: null,
    pendingFieldIds: [],
    reviewedFieldIds: [],
  };
  const validOrigin = {
    requestId: "req-1",
    packageKey: "a".repeat(64),
    instanceId: "inst-1",
    nativeRequestId: "native-1",
  };
  const invalidResult: StructuredWriteResult = {
    status: "invalid",
    resource,
    errors: [{ path: "$", code: "invalid_content", message: "bad" }],
    validationOrigin: validOrigin,
  };
  expect(structuredWriteValidationDiagnostic(invalidResult)).toContain("requestId=req-1");
  expect(structuredWriteValidationDiagnostic(invalidResult)).toContain(`packageKey=${"a".repeat(64)}`);
  expect(structuredWriteValidationDiagnostic({ ...invalidResult, status: "applied" })).toBe("");
});
