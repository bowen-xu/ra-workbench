// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../runtime/appRuntime";
import {createTestNamespacedStorage} from "../runtime/testing/createTestNamespacedStorage";
import {getSourceCatalogGateway, getProjectSourceDirectory, getProjectSourceGateway, projectSourceOwner, projectSourceProviderId} from "./sourceDomainGateways";
import {provideCapabilityService} from "../runtime/plugins/capabilityServices";

const provide = (pluginId: string, service: Record<string, (...args: never[]) => unknown>) =>
  provideCapabilityService({id: "project.sources", version: 1, pluginId, packageKey: undefined, service, available: () => true});

let previous: AppRuntime, owner: AppRuntime;
beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  owner = {mode: "browser", storage: createTestNamespacedStorage(window.localStorage, "source-domain-test:"), gateways: {}, dispose() {}};
  selectAppRuntime(owner);
});
afterEach(() => {owner.storage.clear(); selectAppRuntime(previous);});

it("keeps optional source inventories empty when no domain provider is installed", async () => {
  await expect(getSourceCatalogGateway().list()).resolves.toEqual([]);
  await expect(getProjectSourceGateway().listProjects()).resolves.toEqual([]);
  expect(getAppRuntime()).toBe(owner);
  expect(owner.gateways).toEqual({});
});

it("rejects explicit source reads with the stable unavailable code instead of inventing an object", async () => {
  await expect(getSourceCatalogGateway().get("source-7")).rejects.toMatchObject({
    code: "source_domain_unavailable", message: expect.stringContaining("来源目录能力"),
  });
  await expect(getProjectSourceGateway().listFiles("project-9")).rejects.toMatchObject({
    code: "source_domain_unavailable", message: expect.stringContaining("项目能力"),
  });
  expect(owner.gateways).toEqual({});
});

it("uses providers installed on the same owner even when the source facade was obtained earlier", async () => {
  const catalog = getSourceCatalogGateway(), projects = getProjectSourceGateway();
  const get = vi.fn(async () => ({id: "source-7"})), list = vi.fn(async () => []);
  const listProjects = vi.fn(async () => []), listFiles = vi.fn(async () => []);
  owner.hostPorts = {"source.citations": {get, list}};
  owner.hostPorts["project.sources"] = {listProjects, listFiles};
  await expect(catalog.get("source-7")).resolves.toEqual({id: "source-7"});
  await expect(catalog.list()).resolves.toEqual([]);
  await expect(projects.listProjects()).resolves.toEqual([]);
  await expect(projects.listFiles("project-9")).resolves.toEqual([]);
  expect(get).toHaveBeenCalledExactlyOnceWith("source-7");
  expect(listFiles).toHaveBeenCalledExactlyOnceWith("project-9");
  expect(getAppRuntime()).toBe(owner);
});

it("preserves a provided domain's failure and diagnostics for inventories and explicit reads", async () => {
  const failure = {code: "source_read_failed", requestId: "request-7", operationId: "operation-9", status: 503, message: "safe original cause"};
  const reject = vi.fn(async () => {throw failure;});
  owner.hostPorts = {"source.citations": {get: reject, list: reject}};
  owner.hostPorts["project.sources"] = {listProjects: reject, listFiles: reject};
  for (const read of [
    () => getSourceCatalogGateway().list(), () => getSourceCatalogGateway().get("source-7"),
    () => getProjectSourceGateway().listProjects(), () => getProjectSourceGateway().listFiles("project-9"),
  ]) await expect(read()).rejects.toBe(failure);
  expect(reject).toHaveBeenCalledTimes(4);
});

it("merges the project listings of several providers and answers file reads from the owner", async () => {
  const archive = {listProjects: vi.fn(async () => [{id: "archive-1", title: "稿件"}]), listFiles: vi.fn(async () => [{relativePath: "main.tex", kind: "tex"}])};
  const posts = {listProjects: vi.fn(async () => [{id: "post-1", title: "文章"}]), listFiles: vi.fn(async () => [{relativePath: "draft.md", kind: "other"}])};
  provide("archive_owner", archive); provide("publisher", posts);
  await expect(getProjectSourceGateway().listProjects()).resolves.toEqual([{id: "archive-1", title: "稿件"}, {id: "post-1", title: "文章"}]);
  await expect(getProjectSourceGateway().listFiles("post-1")).resolves.toEqual([{relativePath: "draft.md", kind: "other"}]);
  expect(posts.listFiles).toHaveBeenCalledExactlyOnceWith("post-1");
  expect(archive.listFiles).not.toHaveBeenCalled();
  expect((await projectSourceOwner("post-1"))?.pluginId).toBe("publisher");
  expect(projectSourceProviderId((await projectSourceOwner("post-1"))!.access)).toBe("publisher");
  expect(projectSourceProviderId((await projectSourceOwner("archive-1"))!.access)).toBe("archive_owner");
});

it("rejects a project that two providers claim instead of choosing one", async () => {
  const archiveFiles = vi.fn(async () => []), publisherFiles = vi.fn(async () => []);
  provide("archive_owner", {listProjects: async () => [{id: "same", title: "甲"}], listFiles: archiveFiles});
  provide("publisher", {listProjects: async () => [{id: "same", title: "乙"}], listFiles: publisherFiles});
  await expect(getProjectSourceGateway().listProjects()).rejects.toMatchObject({code: "source_project_duplicate"});
  await expect(projectSourceOwner("same")).rejects.toMatchObject({code: "source_project_duplicate"});
  await expect(getProjectSourceGateway().listFiles("same")).rejects.toMatchObject({code: "source_project_duplicate"});
  expect(archiveFiles).not.toHaveBeenCalled();
  expect(publisherFiles).not.toHaveBeenCalled();
});

it("answers a single provider's file read directly, without a second listing", async () => {
  const listProjects = vi.fn(async () => [{id: "post-1", title: "文章"}]), listFiles = vi.fn(async () => []);
  provide("publisher", {listProjects, listFiles});
  await getProjectSourceGateway().listProjects();
  await getProjectSourceGateway().listFiles("post-1");
  expect(listProjects).toHaveBeenCalledTimes(1);
  expect(listFiles).toHaveBeenCalledExactlyOnceWith("post-1");
});

it("reports a missing owner for a project no provider lists", async () => {
  provide("archive_owner", {listProjects: async () => [{id: "archive-1", title: "稿件"}], listFiles: async () => []});
  provide("publisher", {listProjects: async () => [{id: "post-1", title: "文章"}], listFiles: async () => []});
  expect(await projectSourceOwner("unknown")).toBeUndefined();
  await expect(getProjectSourceGateway().listFiles("unknown")).rejects.toMatchObject({code: "source_domain_unavailable"});
});

it("preserves optional openResource on the owner access returned by getProjectSourceDirectory", async () => {
  const openResource = vi.fn((file: {projectId: string; relativePath: string}) => file.relativePath === "view.json");
  provide("visual_owner", {
    listProjects: async () => [{id: "visual-1", title: "空间"}],
    listFiles: async () => [{relativePath: "view.json", kind: "other"}],
    openResource,
  });
  const access = await getProjectSourceDirectory().owner("visual-1");
  expect(typeof access?.openResource).toBe("function");
  await expect(access?.openResource?.({projectId: "visual-1", relativePath: "view.json"})).resolves.toBe(true);
  await expect(access?.openResource?.({projectId: "visual-1", relativePath: "other.txt"})).resolves.toBe(false);
  expect(openResource).toHaveBeenCalledTimes(2);
});
