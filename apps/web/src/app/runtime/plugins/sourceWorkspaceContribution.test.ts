import {expect, it} from "vitest";
import {assembleWorkbench} from "../../workbenchComposition";
import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import type {RuntimePluginStatus} from "./runtimePluginWorkbench";
import {libraryWorkspaceContribution, sourceDomainProvider} from "./sourceWorkspaceContribution";

const composition = assembleWorkbench([]);
const library: RegisteredPluginView = {key: "plugin:literature_library/library", pluginId: "literature_library",
  id: "library", title: "Library", render: () => null};
const capabilities: Readonly<Record<string, RuntimePluginStatus["provides"]>> = {
  literature_library: [{id: "literature.catalog", version: 1}], "renamed-library": [{id: "literature.catalog", version: 1}],
  old_library: [{id: "literature.catalog", version: 2}], writing_projects: [{id: "writing.projects", version: 1}]};
const status = (pluginId: string, state: RuntimePluginStatus["state"]): RuntimePluginStatus =>
  ({pluginId, state, entryUrl: "/fixture/entry.js", version: "1.0.0", provides: capabilities[pluginId] ?? []});

it("selects the original library role only from its owning package", () => {
  const foreign = {...library, key: "plugin:foreign/library", pluginId: "foreign"};
  expect(libraryWorkspaceContribution([foreign], [status("foreign", "ready")])).toBeUndefined();
  expect(sourceDomainProvider(composition, [foreign], [status("foreign", "ready")], "literature")).toBeUndefined();
  expect(libraryWorkspaceContribution([foreign, library], [status("foreign", "ready"), status("literature_library", "ready")])).toBe(library);
  expect(sourceDomainProvider(composition, [library], [status("literature_library", "ready")], "literature")).toBe(library);
});

it.each(["discovered", "activating", "failed", "deactivating", "disabled"] as const)("does not admit source requests while the registered owner is %s", state => {
  expect(sourceDomainProvider(composition, [library], [status("literature_library", state)], "literature")).toBeUndefined();
});


it("admits runtime writing sources only after the exact file owner binding is ready", () => {
  const writing: RegisteredPluginView = {key: "plugin:writing_projects/writing", pluginId: "writing_projects",
    id: "writing", title: "Writing", render: () => null, writing: {Runtime: () => null, Session: () => null}};
  const ready = [status("writing_projects", "ready")];
  expect(sourceDomainProvider(composition, [writing], ready, "writing")).toBeUndefined();
  expect(sourceDomainProvider(composition, [writing], ready, "writing", {...writing})).toBeUndefined();
  expect(sourceDomainProvider(composition, [writing], ready, "writing", writing)).toBe(writing);
  expect(sourceDomainProvider(composition, [writing], [status("writing_projects", "failed")], "writing", writing)).toBeUndefined();
});

it("selects the owner by its declared capability and version, whatever its plugin id", () => {
  const renamed = {...library, key: "plugin:renamed-library/library", pluginId: "renamed-library"};
  const old = {...library, key: "plugin:old_library/library", pluginId: "old_library"};
  expect(sourceDomainProvider(composition, [old, renamed], [status("old_library", "ready"), status("renamed-library", "ready")], "literature")).toBe(renamed);
  expect(sourceDomainProvider(composition, [old], [status("old_library", "ready")], "literature")).toBeUndefined();
  expect(sourceDomainProvider(composition, [{...renamed, id: "other"}], [status("renamed-library", "ready")], "literature")).toBeUndefined();
});
