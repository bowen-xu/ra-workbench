import {expect, it} from "vitest";
import {assembleWorkbench} from "../../workbenchComposition";
import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import type {RuntimePluginStatus} from "./runtimePluginWorkbench";
import {sourceRoleProvider, sourceWorkspaceContribution} from "./sourceWorkspaceContribution";

const composition = assembleWorkbench([]);
const library: RegisteredPluginView = {key: "plugin:reader/library", pluginId: "reader",
  id: "library", title: "Library", sourceRole: "reader", render: () => null};
const status = (pluginId: string, state: RuntimePluginStatus["state"]): RuntimePluginStatus =>
  ({pluginId, state, entryUrl: "/fixture/entry.js", version: "1.0.0", provides: []});

it("selects a reader role from the package that registers it", () => {
  const foreign = {...library, key: "plugin:foreign/library", pluginId: "foreign"};
  expect(sourceWorkspaceContribution([foreign], [status("foreign", "ready")], "reader")).toBe(foreign);
  expect(sourceRoleProvider(composition, [foreign], [status("foreign", "ready")], "reader")).toBe(foreign);
  expect(sourceWorkspaceContribution([foreign, library], [status("foreign", "ready"), status("reader", "ready")], "reader")).toBe(foreign);
  expect(sourceRoleProvider(composition, [library], [status("reader", "ready")], "reader")).toBe(library);
});

it.each(["discovered", "activating", "failed", "deactivating", "disabled"] as const)("does not admit source requests while the registered owner is %s", state => {
  expect(sourceRoleProvider(composition, [library], [status("reader", state)], "reader")).toBeUndefined();
});


it("admits runtime writing sources only after the exact file owner binding is ready", () => {
  const writing: RegisteredPluginView = {key: "plugin:writing_projects/writing", pluginId: "writing_projects",
    id: "writing", title: "Writing", sourceRole: "editor", render: () => null, writing: {Runtime: () => null, Session: () => null}};
  const ready = [status("writing_projects", "ready")];
  expect(sourceRoleProvider(composition, [writing], ready, "editor")).toBeUndefined();
  expect(sourceRoleProvider(composition, [writing], ready, "editor", {...writing})).toBeUndefined();
  expect(sourceRoleProvider(composition, [writing], ready, "editor", writing)).toBe(writing);
  expect(sourceRoleProvider(composition, [writing], [status("writing_projects", "failed")], "editor", writing)).toBeUndefined();
});

it("selects the owner by its declared role, whatever its plugin id", () => {
  const renamed = {...library, key: "plugin:renamed-reader/library", pluginId: "renamed-reader"};
  const old = {...library, key: "plugin:old-reader/library", pluginId: "old-reader", sourceRole: undefined};
  expect(sourceRoleProvider(composition, [old, renamed], [status("old-reader", "ready"), status("renamed-reader", "ready")], "reader")).toBe(renamed);
  expect(sourceRoleProvider(composition, [old], [status("old-reader", "ready")], "reader")).toBeUndefined();
  expect(sourceRoleProvider(composition, [{...renamed, id: "other"}], [status("renamed-reader", "ready")], "reader")).toMatchObject({id: "other"});
});
