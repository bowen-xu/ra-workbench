import { expect, it, vi } from "vitest";
import { getDoclingGateway } from "./doclingGateway";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  metadataAvailable: true,
  catalogService: undefined as { get(id: string): Promise<unknown> } | undefined,
}));
vi.mock("../runtime/platformCore", () => ({ invoke: native.invoke, isDesktopRuntime: () => true }));
vi.mock("../runtime/appRuntime", () => ({ resolveAppGateway: (name: string, gateway: unknown) =>
  name === "doclingAttachmentMetadata" && native.metadataAvailable
    ? {describe: async () => ({sourceTitle: "合成文献", fileName: "fixture.pdf"})} : gateway }));
vi.mock("../runtime/plugins/capabilityServices", () => ({
  getCapabilityService: (id: string, version: number) =>
    id === "source.catalog" && version === 1 ? native.catalogService : undefined,
}));

it("normalizes native failures for parsing, model operations and service connection", async () => {
  const reason = { code: "start_failed", message: "Docling 服务启动超时" };
  native.invoke.mockRejectedValue(reason);
  const gateway = getDoclingGateway();
  for (const call of [() => gateway.parseAttachment("source", "pdf", { force: true }), () => gateway.connectService(), () => gateway.downloadModels()]) {
    await expect(call()).rejects.toMatchObject({ message: "[start_failed] Docling 服务启动超时", cause: reason });
  }
  const detail = { id: "parse" };
  native.invoke.mockImplementation(async (command: string) => command === "start_docling_parse_task" ? { id: "task", state: "succeeded", parseRunId: "parse" } : detail);
  expect(await gateway.parseAttachment("source", "pdf", { force: true })).toBe(detail);
  expect(native.invoke).toHaveBeenCalledWith("start_docling_parse_task", { itemId: "source", attachmentId: "pdf", force: true });
  expect(native.invoke).toHaveBeenLastCalledWith("get_docling_parse_run", { runId: "parse" });
});

it("resolves metadata via source.catalog capability and falls back gracefully without blocking parsing", async () => {
  native.metadataAvailable = false;
  native.invoke.mockClear();
  const detail = { id: "parse-fallback" };
  native.invoke.mockImplementation(async (command: string) => command === "start_docling_parse_task" ? { id: "task", state: "succeeded", parseRunId: "parse-fallback" } : detail);
  try {
    const get = vi.fn().mockResolvedValue({ title: "Catalog Item", attachments: [{ id: "pdf", displayName: "doc.pdf" }] });
    native.catalogService = { get };
    expect(await getDoclingGateway().parseAttachment("source", "pdf", { force: false })).toBe(detail);
    expect(get).toHaveBeenCalledWith("source");
    expect(native.invoke).toHaveBeenCalledWith("start_docling_parse_task", { itemId: "source", attachmentId: "pdf", force: false });

    native.catalogService = undefined;
    expect(await getDoclingGateway().parseAttachment("source", "pdf", { force: false })).toBe(detail);
  } finally {
    native.metadataAvailable = true;
    native.catalogService = undefined;
  }
});
