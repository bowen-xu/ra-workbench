import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {AppRuntime} from "../runtime/appRuntime";
import {getOptionalCapability} from "./domainCapabilities";
import {provideCapabilityService} from "../runtime/plugins/capabilityServices";

interface SyntheticCatalogQuery {
  readonly category: "all";
  readonly view: "recent";
  readonly limit: number;
}
interface SyntheticCatalogPage {
  readonly items: readonly unknown[];
  readonly revision: number;
  readonly pendingCount: number;
  readonly errorCount: number;
  readonly issues: readonly unknown[];
}
interface SyntheticCatalogPreparation {
  readonly processedCount: number;
  readonly pendingCount: number;
  readonly errorCount: number;
}
interface SyntheticCatalogGateway {
  queryCatalog(query: SyntheticCatalogQuery): Promise<SyntheticCatalogPage>;
  prepareCatalog(options?: {readonly scope?: string; readonly retryErrors?: boolean}): Promise<SyntheticCatalogPreparation>;
}

const state = vi.hoisted(() => ({runtime: undefined as AppRuntime | undefined}));
vi.mock("../runtime/appRuntime", () => ({getAppRuntime: () => state.runtime}));
const capability = "synthetic.item-catalog";
const query: SyntheticCatalogQuery = {category: "all", view: "recent", limit: 20};
const page: SyntheticCatalogPage = {items: [], revision: 3, pendingCount: 0, errorCount: 0, issues: []};
const preparation: SyntheticCatalogPreparation = {processedCount: 0, pendingCount: 0, errorCount: 0};
const releases: (() => void)[] = [];
function runtime(mode: AppRuntime["mode"] = "preview"): AppRuntime {
  return {mode, storage: {} as Storage, gateways: {}, dispose() {}};
}
function catalog() {
  return {
    queryCatalog: vi.fn<SyntheticCatalogGateway["queryCatalog"]>().mockResolvedValue(page),
    prepareCatalog: vi.fn<SyntheticCatalogGateway["prepareCatalog"]>().mockResolvedValue(preparation),
  };
}
function provide(service: object, available = () => true, id = capability): () => void {
  const release = provideCapabilityService({id, version: 1, pluginId: "synthetic-plugin", packageKey: "synthetic-package", service, available});
  releases.push(release); return release;
}
function requireCatalog(): SyntheticCatalogGateway {
  const selected = getOptionalCapability<SyntheticCatalogGateway>(capability, 1);
  if (!selected) throw new Error("catalog not provided");
  return selected;
}
beforeEach(() => {state.runtime = runtime();});
afterEach(() => {for (const release of releases.splice(0)) release();});

describe("optional plugin catalog capability lookup", () => {
  it.each(["browser", "desktop", "preview"] as const)("reports absence in %s without consulting legacy gateways or storage", mode => {
    const selected = runtime(mode), readGateway = vi.fn(() => {throw new Error("Core gateway must not be read");});
    Object.defineProperty(selected.gateways as Record<string, unknown>, "legacyPluginGateway", {get: readGateway});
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
    expect(provider.queryCatalog).not.toHaveBeenCalled();
    expect(port.queryCatalog).not.toHaveBeenCalled();
    await requireCatalog().queryCatalog(query);
    expect(port.queryCatalog).toHaveBeenCalledExactlyOnceWith(query);
    expect(provider.queryCatalog).not.toHaveBeenCalled();
  });

  it("uses only the two finite methods of the ready provider and forwards parameters and results", async () => {
    const provider = catalog();
    let ready = false;
    provide({...provider, nonCallable: "not a method"}, () => ready);
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    ready = true;
    const selected = requireCatalog(), options = {scope: "archived", retryErrors: true} as const;
    expect(Object.keys(selected).sort()).toEqual(["prepareCatalog", "queryCatalog"]);
    await expect(selected.queryCatalog(query)).resolves.toBe(page);
    await expect(selected.prepareCatalog(options)).resolves.toBe(preparation);
    expect(provider.queryCatalog.mock.calls[0]?.[0]).toBe(query);
    expect(provider.prepareCatalog.mock.calls[0]?.[0]).toBe(options);
  });

  it("preserves original query, preparation and cancellation errors rather than falling back", async () => {
    const provider = catalog(); provide(provider);
    const selected = requireCatalog();
    const conflict = Object.assign(new Error("note_catalog_changed"), {code: "revision_conflict", currentRevision: 19, status: 409});
    const failure = Object.assign(new Error("preparation failed"), {code: "storage_error", requestId: "synthetic-prepare"});
    provider.queryCatalog.mockRejectedValueOnce(conflict);
    provider.prepareCatalog.mockRejectedValueOnce(failure);
    await expect(selected.queryCatalog(query)).rejects.toBe(conflict);
    await expect(selected.prepareCatalog()).rejects.toBe(failure);
    const canceled = new DOMException("synthetic cancellation", "AbortError");
    provider.queryCatalog.mockRejectedValueOnce(canceled);
    provider.prepareCatalog.mockRejectedValueOnce(canceled);
    await expect(selected.queryCatalog(query)).rejects.toBe(canceled);
    await expect(selected.prepareCatalog()).rejects.toBe(canceled);
  });

  it("never resurrects a deactivated provider from a retained Core gateway or rebinds its captured methods", async () => {
    const first = catalog(), second = catalog();
    let ready = true;
    const release = provide(first, () => ready), captured = requireCatalog();
    ready = false;
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    await expect(captured.queryCatalog(query)).rejects.toMatchObject({code: "plugin_capability_ended", capability});
    release();
    provide(second);
    await expect(requireCatalog().queryCatalog(query)).resolves.toBe(page);
    await expect(captured.prepareCatalog()).rejects.toMatchObject({code: "plugin_capability_ended", capability});
    expect(first.queryCatalog).not.toHaveBeenCalled();
    expect(first.prepareCatalog).not.toHaveBeenCalled();
    expect(second.prepareCatalog).not.toHaveBeenCalled();
  });

  it("retains already accepted work through provider disposal but rejects subsequent calls", async () => {
    const provider = catalog();
    let finish: (value: typeof page) => void = () => {throw new Error("read not started");};
    provider.queryCatalog.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const release = provide(provider), selected = requireCatalog();
    const pending = selected.queryCatalog(query);
    release();
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    await expect(selected.queryCatalog(query)).rejects.toMatchObject({code: "plugin_capability_ended"});
    finish(page);
    await expect(pending).resolves.toBe(page);
    expect(provider.queryCatalog).toHaveBeenCalledOnce();
  });

  it("does not reuse an earlier runtime's provider", async () => {
    provide(catalog());
    const selected = requireCatalog();
    state.runtime = runtime();
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
    await expect(selected.queryCatalog(query)).rejects.toMatchObject({code: "plugin_capability_ended"});
  });

  it("keeps independent capability channels isolated across host ports and providers", () => {
    const service = {list: vi.fn(async () => []), get: vi.fn(async () => undefined)};
    state.runtime = {...runtime(), hostPorts: {"synthetic.citations": service}};
    expect(getOptionalCapability("synthetic.citations", 1)).toBe(service);
    state.runtime = runtime();
    provide(service, () => true, "synthetic.citations");
    expect(getOptionalCapability("synthetic.citations", 1)).toMatchObject({list: expect.any(Function), get: expect.any(Function)});
    expect(getOptionalCapability(capability, 1)).toBeUndefined();
  });
});
