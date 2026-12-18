// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it} from "vitest";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../appRuntime";
import {
  getCapabilityServiceRevision,
  getOptionalCapability,
  getOptionalCapabilityProviders,
  subscribeCapabilityServices,
} from "../../public/domainCapabilities";
import {CapabilityServiceError, getCapabilityProviders, getCapabilityService, provideCapabilityService} from "./capabilityServices";

let previous: AppRuntime, owner: AppRuntime;
beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  owner = {mode: "browser", storage: getAppRuntime().storage, gateways: {}, dispose() {}};
  selectAppRuntime(owner);
});
afterEach(() => selectAppRuntime(previous));
const provide = (id: string, pluginId: string, service: Record<string, () => unknown>, available: () => boolean = () => true) =>
  provideCapabilityService({id, version: 1, pluginId, packageKey: undefined, service, available});

it("keeps one owner for an ordinary capability and reports a second provider as a conflict", () => {
  const first = {list: async () => ["first"]}, second = {list: async () => ["second"]};
  provide("source.citations", "catalog_provider", first);
  expect(() => provide("source.citations", "another_plugin", second)).toThrow(CapabilityServiceError);
  expect(() => provide("source.citations", "another_plugin", second)).toThrow(expect.objectContaining({code: "plugin_capability_conflict"}));
  expect(getOptionalCapability<{list: () => Promise<string[]>}>("source.citations", 1)?.list).toBeTypeOf("function");
});

it("lets several plugins each own projects and lists them in activation order", async () => {
  const archive = {listProjects: async () => [{id: "archive-1", title: "稿件"}], listFiles: async () => []};
  const posts = {listProjects: async () => [{id: "post", title: "文章"}], listFiles: async () => [], readTextFile: async () => ({content: "", sha256: ""})};
  const releaseArchive = provide("project.sources", "archive_owner", archive);
  // One owner still answers the ordinary single-service lookup.
  expect(getOptionalCapability("project.sources", 1)).toBe(getCapabilityService("project.sources", 1));
  provide("project.sources", "publisher", posts);
  // Two owners have no single service: callers must list the providers instead.
  expect(getCapabilityService("project.sources", 1)).toBeUndefined();
  expect(getOptionalCapabilityProviders("project.sources", 1).map(provider => provider.pluginId)).toEqual(["archive_owner", "publisher"]);
  for (const provider of getCapabilityProviders<{listProjects: () => Promise<readonly unknown[]>}>("project.sources", 1)) {
    expect(await provider.service.listProjects()).toEqual([{id: expect.any(String), title: expect.any(String)}]);
  }
  releaseArchive();
  expect(getCapabilityProviders("project.sources", 1).map(provider => provider.pluginId)).toEqual(["publisher"]);
  expect(getCapabilityService("project.sources", 1)).toBe(getCapabilityProviders("project.sources", 1)[0]!.service);
});

it("refuses a second registration by the same plugin", () => {
  provide("project.sources", "publisher", {listProjects: async () => [], listFiles: async () => []});
  expect(() => provide("project.sources", "publisher", {listProjects: async () => [], listFiles: async () => []}))
    .toThrow(expect.objectContaining({code: "plugin_capability_conflict"}));
});

it("ends a released or unavailable provider and rejects members captured earlier", async () => {
  let available = true;
  const release = provide("project.sources", "publisher", {listProjects: async () => [{id: "post", title: "文章"}], listFiles: async () => []}, () => available);
  const captured = getCapabilityProviders<{listProjects: () => Promise<unknown[]>}>("project.sources", 1)[0]!.service.listProjects;
  await expect(captured()).resolves.toEqual([{id: "post", title: "文章"}]);
  available = false;
  expect(getCapabilityProviders("project.sources", 1)).toEqual([]);
  await expect(captured()).rejects.toMatchObject({code: "plugin_capability_ended", pluginId: "publisher"});
  available = true;
  release();
  expect(getCapabilityProviders("project.sources", 1)).toEqual([]);
});

it("follows the selected runtime: an earlier owner's providers are no longer live", () => {
  provide("project.sources", "publisher", {listProjects: async () => [], listFiles: async () => []});
  selectAppRuntime({...owner, gateways: {}});
  expect(getCapabilityProviders("project.sources", 1)).toEqual([]);
  selectAppRuntime(owner);
  expect(getCapabilityProviders("project.sources", 1).map(provider => provider.pluginId)).toEqual(["publisher"]);
});

it("lets an application-selected port replace every activated provider", () => {
  provide("project.sources", "publisher", {listProjects: async () => [], listFiles: async () => []});
  const port = {listProjects: async () => [], listFiles: async () => []};
  owner = {...owner, hostPorts: {"project.sources": port}}; selectAppRuntime(owner);
  expect(getOptionalCapabilityProviders("project.sources", 1)).toEqual([{pluginId: "", service: port}]);
  expect(getOptionalCapability("project.sources", 1)).toBe(port);
});

it("still rejects a service without callable members", () => {
  expect(() => provide("project.sources", "publisher", {})).toThrow(expect.objectContaining({code: "plugin_capability_invalid"}));
});

it("passes arguments through to the provider and keeps its this binding", async () => {
  const service = {prefix: "p", async listFiles(projectId: string) { return [`${(this as {prefix: string}).prefix}:${projectId}`]; }, listProjects: async () => []};
  provide("project.sources", "publisher", service);
  await expect(getCapabilityProviders<{listFiles: (id: string) => Promise<string[]>}>("project.sources", 1)[0]!.service.listFiles("post")).resolves.toEqual(["p:post"]);
});

it("binds plain nested method namespaces and enforces provider liveness on them", async () => {
  let available = true;
  const service = {
    list: async () => ["item-1"],
    hbs: {
      prefix: "hbs",
      async read(resourceId: string) { return `${this.prefix}:${resourceId}`; },
    },
  };
  const release = provideCapabilityService({
    id: "source.structuredResources", version: 1, pluginId: "structured_provider", packageKey: "pkg-1",
    service, available: () => available,
  });
  const capability = getOptionalCapability<{
    readonly list: () => Promise<string[]>;
    readonly hbs?: { readonly read: (resourceId: string) => Promise<string>; readonly prefix?: string };
  }>("source.structuredResources", 1);
  expect(capability?.hbs).toBeDefined();
  expect(Object.isFrozen(capability?.hbs)).toBe(true);
  expect(capability?.hbs?.prefix).toBeUndefined();
  const capturedRead = capability!.hbs!.read;
  await expect(capturedRead("res-1")).resolves.toBe("hbs:res-1");
  available = false;
  await expect(capturedRead("res-1")).rejects.toMatchObject({code: "plugin_capability_ended", pluginId: "structured_provider"});
  available = true;
  release();
  await expect(capturedRead("res-1")).rejects.toMatchObject({code: "plugin_capability_ended", pluginId: "structured_provider"});
});

it("rejects services that only contain empty nested objects", () => {
  expect(() => provideCapabilityService({
    id: "source.structuredResources", version: 1, pluginId: "structured_provider", packageKey: undefined,
    service: {hbs: {}}, available: () => true,
  })).toThrow(expect.objectContaining({code: "plugin_capability_invalid"}));
});

it("merges note.catalog-sources@1 providers and notifies subscribers through public exports", () => {
  const revisions: number[] = [];
  const startRevision = getCapabilityServiceRevision();
  const unsubscribe = subscribeCapabilityServices(() => {
    revisions.push(getCapabilityServiceRevision());
  });
  try {
    const releaseFirst = provide("note.catalog-sources", "source_a", {
      query: async () => ({items: [], revision: 1, pendingCount: 0, errorCount: 0, issues: []}),
      open: async () => {},
    });
    const releaseSecond = provide("note.catalog-sources", "source_b", {
      query: async () => ({items: [], revision: 2, pendingCount: 0, errorCount: 0, issues: []}),
      open: async () => {},
    });
    expect(getOptionalCapabilityProviders("note.catalog-sources", 1).map(provider => provider.pluginId))
      .toEqual(["source_a", "source_b"]);
    expect(getOptionalCapability("note.catalog-sources", 1)).toBeUndefined();
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    expect(getCapabilityServiceRevision()).toBeGreaterThan(startRevision);
    releaseFirst();
    expect(getOptionalCapabilityProviders("note.catalog-sources", 1).map(provider => provider.pluginId))
      .toEqual(["source_b"]);
    releaseSecond();
    expect(getOptionalCapabilityProviders("note.catalog-sources", 1)).toEqual([]);
  } finally {
    unsubscribe();
  }
});
