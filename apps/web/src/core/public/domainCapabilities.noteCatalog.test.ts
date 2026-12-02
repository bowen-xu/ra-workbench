import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {WritingNoteCatalogGateway} from "@research-assistant/data/notes";
import type {AppRuntime} from "../runtime/appRuntime";
import {getOptionalCapability, getOptionalLiteratureGateway} from "./domainCapabilities";
import {provideCapabilityService} from "../runtime/plugins/capabilityServices";

const state = vi.hoisted(() => ({runtime: undefined as AppRuntime | undefined}));
vi.mock("../runtime/appRuntime", () => ({getAppRuntime: () => state.runtime}));
const capability = "writing.note-catalog";
const query = {category: "all", view: "recent", limit: 20} as const;
const page = {items: [], revision: 3, pendingCount: 0, errorCount: 0, issues: []};
const preparation = {processedCount: 0, pendingCount: 0, errorCount: 0};
const releases: (() => void)[] = [];
function runtime(mode: AppRuntime["mode"] = "preview"): AppRuntime {
  return {mode, storage: {} as Storage, gateways: {}, dispose() {}};
}
function catalog() {
  return {
    queryWritingNoteCatalog: vi.fn<WritingNoteCatalogGateway["queryWritingNoteCatalog"]>().mockResolvedValue(page),
    prepareWritingNoteCatalog: vi.fn<WritingNoteCatalogGateway["prepareWritingNoteCatalog"]>().mockResolvedValue(preparation),
  };
}
function provide(service: object, available = () => true, id = capability): () => void {
  const release = provideCapabilityService({id, version: 1, pluginId: "synthetic-writing", packageKey: "synthetic-package", service, available});
  releases.push(release); return release;
}
function requireCatalog(): WritingNoteCatalogGateway {
  const selected = getOptionalCapability<WritingNoteCatalogGateway>(capability, 1);
  if (!selected) throw new Error("catalog not provided");
  return selected;
}
beforeEach(() => {state.runtime = runtime();});
afterEach(() => {for (const release of releases.splice(0)) release();});

describe("optional writing note catalog lookup", () => {
  it.each(["browser", "desktop", "preview"] as const)("reports absence in %s without consulting Core writing gateways or storage", mode => {
    const selected = runtime(mode), readGateway = vi.fn(() => {throw new Error("Core gateway must not be read");});
    Object.defineProperty(selected.gateways, "getWritingGateway", {get: readGateway});
    Object.defineProperty(selected, "storage", {get() {throw new Error("storage must not be read");}});
    state.runtime = selected;
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    expect(readGateway).not.toHaveBeenCalled();
  });

  it("prefers an explicit preview host port over an activated provider without invoking either", async () => {
    const port = catalog(), provider = catalog();
    state.runtime = {...runtime(), hostPorts: {[capability]: port}};
    provide(provider);
    expect(getOptionalCapability(capability, 1)).toBe(port);
    expect(provider.queryWritingNoteCatalog).not.toHaveBeenCalled();
    expect(port.queryWritingNoteCatalog).not.toHaveBeenCalled();
    await requireCatalog().queryWritingNoteCatalog(query);
    expect(port.queryWritingNoteCatalog).toHaveBeenCalledExactlyOnceWith(query);
    expect(provider.queryWritingNoteCatalog).not.toHaveBeenCalled();
  });

  it("uses only the two finite methods of the ready provider and forwards parameters and results", async () => {
    const provider = catalog();
    let ready = false;
    provide({...provider, nonCallable: "not a method"}, () => ready);
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    ready = true;
    const selected = requireCatalog(), options = {scope: "archived", retryErrors: true} as const;
    expect(Object.keys(selected).sort()).toEqual(["prepareWritingNoteCatalog", "queryWritingNoteCatalog"]);
    await expect(selected.queryWritingNoteCatalog(query)).resolves.toBe(page);
    await expect(selected.prepareWritingNoteCatalog(options)).resolves.toBe(preparation);
    expect(provider.queryWritingNoteCatalog.mock.calls[0]?.[0]).toBe(query);
    expect(provider.prepareWritingNoteCatalog.mock.calls[0]?.[0]).toBe(options);
  });

  it("preserves original query, preparation and cancellation errors rather than falling back", async () => {
    const provider = catalog(); provide(provider);
    const selected = requireCatalog();
    const conflict = Object.assign(new Error("note_catalog_changed"), {code: "revision_conflict", currentRevision: 19, status: 409});
    const failure = Object.assign(new Error("preparation failed"), {code: "storage_error", requestId: "synthetic-prepare"});
    provider.queryWritingNoteCatalog.mockRejectedValueOnce(conflict);
    provider.prepareWritingNoteCatalog.mockRejectedValueOnce(failure);
    await expect(selected.queryWritingNoteCatalog(query)).rejects.toBe(conflict);
    await expect(selected.prepareWritingNoteCatalog()).rejects.toBe(failure);
    const canceled = new DOMException("synthetic cancellation", "AbortError");
    provider.queryWritingNoteCatalog.mockRejectedValueOnce(canceled);
    provider.prepareWritingNoteCatalog.mockRejectedValueOnce(canceled);
    await expect(selected.queryWritingNoteCatalog(query)).rejects.toBe(canceled);
    await expect(selected.prepareWritingNoteCatalog()).rejects.toBe(canceled);
  });

  it("never resurrects a deactivated provider from a retained Core gateway or rebinds its captured methods", async () => {
    const first = catalog(), second = catalog(), retained = catalog();
    state.runtime = {...runtime(), gateways: {getWritingGateway: {noteCatalog: retained} as NonNullable<AppRuntime["gateways"]["getWritingGateway"]>}};
    let ready = true;
    const release = provide(first, () => ready), captured = requireCatalog();
    ready = false;
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    await expect(captured.queryWritingNoteCatalog(query)).rejects.toMatchObject({code: "plugin_capability_ended", capability});
    release();
    provide(second);
    await expect(requireCatalog().queryWritingNoteCatalog(query)).resolves.toBe(page);
    await expect(captured.prepareWritingNoteCatalog()).rejects.toMatchObject({code: "plugin_capability_ended", capability});
    expect(first.queryWritingNoteCatalog).not.toHaveBeenCalled();
    expect(first.prepareWritingNoteCatalog).not.toHaveBeenCalled();
    expect(retained.queryWritingNoteCatalog).not.toHaveBeenCalled();
    expect(second.prepareWritingNoteCatalog).not.toHaveBeenCalled();
  });

  it("retains already accepted work through provider disposal but rejects subsequent calls", async () => {
    const provider = catalog();
    let finish: (value: typeof page) => void = () => {throw new Error("read not started");};
    provider.queryWritingNoteCatalog.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const release = provide(provider), selected = requireCatalog();
    const pending = selected.queryWritingNoteCatalog(query);
    release();
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    await expect(selected.queryWritingNoteCatalog(query)).rejects.toMatchObject({code: "plugin_capability_ended"});
    finish(page);
    await expect(pending).resolves.toBe(page);
    expect(provider.queryWritingNoteCatalog).toHaveBeenCalledOnce();
  });

  it("does not reuse an earlier runtime's provider", async () => {
    provide(catalog());
    const selected = requireCatalog();
    state.runtime = runtime();
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    await expect(selected.queryWritingNoteCatalog(query)).rejects.toMatchObject({code: "plugin_capability_ended"});
  });

  it("does not change the existing literature host-port and provider lookup", () => {
    const service = {list: vi.fn(async () => []), get: vi.fn(async () => undefined)};
    state.runtime = {...runtime(), hostPorts: {"literature.citations": service}};
    expect(getOptionalLiteratureGateway()).toBe(service);
    state.runtime = runtime();
    provide(service, () => true, "literature.citations");
    expect(getOptionalLiteratureGateway()).toMatchObject({list: expect.any(Function), get: expect.any(Function)});
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
  });
});
