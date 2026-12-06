import {describe, expect, it} from "vitest";
import {RuntimePluginWorkbenchError} from "../../../app/runtime/plugins/runtimePluginWorkbench";
import {RuntimePluginLoadingError} from "../../../app/runtime/plugins/installRuntimePluginLoading";
import {pluginFailureText} from "./pluginFailureText";
import {RuntimePluginLoadError} from "./loader";

const entry = "ra-workbench://app/plugins/" + "a".repeat(64);

describe("pluginFailureText", () => {
  it("keeps every code, plugin id and cause while dropping repeated package entry URLs", () => {
    const cause = new RuntimePluginWorkbenchError("plugin_view_invalid", "sample_library", entry);
    const error = new RuntimePluginWorkbenchError("plugin_activation_failed", "sample_library", entry, {cause});
    expect(pluginFailureText(error)).toBe("plugin_activation_failed: sample_library ← plugin_view_invalid: sample_library");
  });
  it("names the blocked dependency, the view, the phase and the timeout", () => {
    const provider = new RuntimePluginWorkbenchError("plugin_activation_failed", "timeline", entry, {cause: new TypeError("x is not a function")});
    const dependent = new RuntimePluginWorkbenchError("plugin_dependency_failed", "diagram", entry, {cause: provider}, undefined, "timeline");
    expect(dependent.phase).toBe("timeline");
    expect(pluginFailureText(dependent)).toBe(
      "plugin_dependency_failed: diagram（依赖 timeline） ← plugin_activation_failed: timeline ← TypeError: x is not a function");
    expect(pluginFailureText(new RuntimePluginWorkbenchError("plugin_view_route_conflict", "diagram", entry, undefined, "notes")))
      .toBe("plugin_view_route_conflict: diagram / notes");
    expect(pluginFailureText(new RuntimePluginWorkbenchError("plugin_lifecycle_timeout", "diagram", entry, undefined, undefined, "activate", 30_000)))
      .toBe("plugin_lifecycle_timeout: diagram / activate / 30000ms");
  });
  it("keeps the field and expected/actual values of manifest, compatibility and import diagnostics", () => {
    const cause = new SyntaxError("Unexpected token");
    expect(pluginFailureText(new RuntimePluginLoadError({code: "plugin_api_incompatible", pluginId: "bad", packageKey: "a".repeat(64),
      expected: "1", actual: "2"}))).toBe("plugin_api_incompatible: bad（需要 1，实际 2）");
    expect(pluginFailureText(new RuntimePluginLoadError({code: "plugin_import_failed", pluginId: "broken", packageKey: "a".repeat(64)}, {cause})))
      .toBe("plugin_import_failed: broken ← SyntaxError: Unexpected token");
    expect(pluginFailureText(new RuntimePluginLoadError({code: "plugin_discovery_invalid", pluginId: "<discovery>", field: "packages[0]"})))
      .toBe("plugin_discovery_invalid: <discovery> / packages[0]");
  });
  it("retains a native bridge record and the original compatibility values", () => {
    const cause = {code: "runtime_plugin_unavailable", message: "插件目录不可用"};
    expect(pluginFailureText(new RuntimePluginLoadError({code: "plugin_discovery_failed", pluginId: "<discovery>"}, {cause})))
      .toBe("plugin_discovery_failed: <discovery> ← runtime_plugin_unavailable：插件目录不可用");
    expect(pluginFailureText(cause)).toBe("runtime_plugin_unavailable：插件目录不可用");
  });
  it("joins the members of one aggregate as alternatives and follows its own cause", () => {
    const cause = new AggregateError([new Error("activate failed"), new TypeError("cleanup failed")], "Plugin activation and owned cleanup failed");
    expect(pluginFailureText(new Error("plugin_activation_cleanup_failed: notes", {cause})))
      .toBe("plugin_activation_cleanup_failed: notes ← activate failed；TypeError: cleanup failed");
  });
  it("joins loading failures the same way and skips an opaque event cause, cyclic chains and empty values", () => {
    expect(pluginFailureText(new Error("plugin_stylesheet_failed: notes", {cause: new Event("error")}))).toBe("plugin_stylesheet_failed: notes");
    const first = new Error("first"), second = new Error("second");
    first.cause = second; second.cause = first;
    expect(pluginFailureText(first)).toBe("first ← second");
    expect(pluginFailureText("plugin_not_active：插件未在本次运行中激活")).toBe("plugin_not_active：插件未在本次运行中激活");
    expect(pluginFailureText(new RuntimePluginLoadingError({code: "plugin_dependency_failed", pluginId: "dependent", dependencyId: "broken"},
      {cause: new Error("plugin_stylesheet_failed: broken")}))).toBe("plugin_dependency_failed: dependent（依赖 broken） ← plugin_stylesheet_failed: broken");
    expect(pluginFailureText(undefined)).toBe("");
  });
});
