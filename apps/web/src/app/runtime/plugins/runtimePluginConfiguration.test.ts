// @vitest-environment happy-dom
import {beforeEach, describe, expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {ConfigurationSetting, PluginConfigurationDeclaration} from "../../../core/contracts/configuration";
import {ConfigurationError} from "../../../core/configuration/configuration";
import type {LoadedRuntimePlugin} from "../../../core/runtime/plugins/loader";
import {bindRuntimePluginConfigurations} from "./runtimePluginConfiguration";

const legacy = "research-assistant:workspace.v1:";
const generated = "research-assistant:runtime-plugin.v1:";
const visible: ConfigurationSetting<boolean> = {key: "visible", schema: {type: "boolean"}, defaultValue: true,
  scopes: ["application", "resource"], effect: "immediate"};
const resource = (resourceId: string) => ({kind: "resource", resourceId} as const);
function declaration(owner = "fixture", legacyStorage?: unknown, settings: readonly ConfigurationSetting[] = [visible]) {
  return {owner, settings, ...(legacyStorage === undefined ? {} : {legacyStorage})};
}
function plugin(owner = "fixture", configuration: unknown = declaration(owner)): LoadedRuntimePlugin {
  const manifest = decodePluginManifest({formatVersion: 1, id: owner, version: "1.0.0", apiVersion: 1,
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []}});
  // Deliberately malformed JS modules exercise the receiving runtime boundary.
  return {manifest, entryUrl: `/fixtures/${owner}/index.js`, styles: [],
    module: {activate() {}, configuration: configuration as PluginConfigurationDeclaration}};
}
function open(configuration: unknown = declaration(), owner = "fixture", storage: Storage = localStorage) {
  const bound = bindRuntimePluginConfigurations(storage, [plugin(owner, configuration)]).get(owner);
  if (!bound) throw new Error("Fixture configuration was not bound");
  return bound;
}
function expectInvalid(configuration: unknown, code = "configuration_declaration_invalid", setting?: string) {
  const values = new Map([[legacy + "notes-mode", '  "dependent" \n'], [legacy + "location", '{"view":"notes"}']]);
  const storage: Storage = {get length() {return values.size;}, key: index => [...values.keys()][index] ?? null,
    getItem: vi.fn(key => values.get(key) ?? null), setItem: vi.fn(), removeItem: vi.fn(), clear: vi.fn()};
  let failure: unknown;
  try { open(configuration, "fixture", storage); } catch (reason) { failure = reason; }
  expect(failure).toBeInstanceOf(ConfigurationError);
  expect(failure).toMatchObject({code, owner: "fixture", ...(setting === undefined ? {} : {setting})});
  expect(storage.getItem).not.toHaveBeenCalled(); expect(storage.setItem).not.toHaveBeenCalled();
  expect(storage.removeItem).not.toHaveBeenCalled(); expect(storage.clear).not.toHaveBeenCalled();
  expect([...values]).toEqual([[legacy + "notes-mode", '  "dependent" \n'], [legacy + "location", '{"view":"notes"}']]);
}
beforeEach(() => localStorage.clear());

describe("runtime plugin configuration compatibility", () => {
  it("keeps Core-only composition empty and does not infer legacy routes from a plugin ID", () => {
    expect(bindRuntimePluginConfigurations(localStorage, [])).toEqual(new Map());
    const without = plugin(); delete (without.module as {configuration?: unknown}).configuration;
    expect(bindRuntimePluginConfigurations(localStorage, [without]).size).toBe(0);
    localStorage.setItem(legacy + "notes-mode", '"dependent"');
    const mode: ConfigurationSetting<string> = {key: "mode", defaultValue: "all", schema: {type: "string", enum: ["all", "dependent"]}, scopes: ["application"], effect: "immediate"};
    const bound = open(declaration("notes_fixture", undefined, [mode]), "notes_fixture");
    expect(bound.get("mode")).toBe("all"); bound.update("mode", "dependent");
    expect(localStorage.getItem(generated + "notes_fixture:mode")).toBe('"dependent"');
    expect(localStorage.getItem(legacy + "notes-mode")).toBe('"dependent"');
  });

  it("assigns isolated App addresses for new owners/settings and preserves fallback, remove and reopen", () => {
    const plugins = [plugin(), plugin("other")], configurations = bindRuntimePluginConfigurations(localStorage, plugins);
    const first = configurations.get("fixture"), second = configurations.get("other");
    if (!first || !second) throw new Error("Fixture owners missing");
    expect(first.inspect("visible")).toMatchObject({value: true, origin: "default"});
    first.update("visible", false); first.update("visible", true, resource("论文:one"));
    expect(localStorage.getItem(generated + "fixture:visible")).toBe("false");
    expect(localStorage.getItem(generated + "fixture:visible:resource:论文:one")).toBe("true");
    expect(second.get("visible")).toBe(true);
    const reopened = open();
    expect(reopened.inspect("visible", resource("论文:one"))).toMatchObject({applicationValue: false, resourceValue: true, value: true, origin: "resource"});
    reopened.update("visible", undefined, resource("论文:one")); expect(reopened.get("visible", resource("论文:one"))).toBe(false);
    reopened.update("visible", undefined); expect(reopened.get("visible")).toBe(true); expect(localStorage.length).toBe(0);
  });

  const historical: {owner: string; setting: ConfigurationSetting; address: string; raw: string; value: unknown}[] = [
    {owner: "notes_fixture", setting: {key: "mode", schema: {type: "string", enum: ["all", "independent", "dependent"]}, defaultValue: "all", scopes: ["application"], effect: "immediate"}, address: "notes-mode", raw: '  "dependent" \n', value: "dependent"},
    {owner: "notes_fixture", setting: {key: "scope", schema: {type: "string", enum: ["recent", "favorites", "archive", "trash"]}, defaultValue: "recent", scopes: ["application"], effect: "immediate"}, address: "notes-scope", raw: '"trash"', value: "trash"},
    {owner: "notes_fixture", setting: {...visible, key: "explorerOpen", defaultValue: false, scopes: ["application"]}, address: "notes-explorer-open", raw: " true \n", value: true},
    {owner: "notes_fixture", setting: {...visible, key: "fullIndex", defaultValue: false, scopes: ["application"]}, address: "notes-full-index", raw: "true", value: true},
    {owner: "source_fixture", setting: {key: "sort", schema: {type: "object", properties: {key: {type: "string", enum: ["created", "title", "creator", "itemType", "year", "attachment"]}, direction: {type: "string", enum: ["ascending", "descending"]}}}, defaultValue: {key: "created", direction: "descending"}, scopes: ["application"], effect: "immediate"}, address: "library-sort", raw: '{ "direction": "ascending", "key": "title" }', value: {direction: "ascending", key: "title"}},
    {owner: "project_fixture", setting: {...visible, key: "outlineVisible"}, address: "outline-visible", raw: " false ", value: false},
  ];
  it.each(historical)("retains exact $address bytes with a declaring compatibility fixture", ({owner, setting, address, raw, value}) => {
    localStorage.setItem(legacy + address, raw);
    const configuration = declaration(owner, {[setting.key]: {application: legacy + address}}, [setting]);
    expect(open(configuration, owner).inspect(setting.key)).toMatchObject({value, origin: "application", invalidScopes: []});
    expect(open(configuration, owner).get(setting.key)).toEqual(value);
    expect(localStorage.getItem(legacy + address)).toBe(raw); expect(localStorage.length).toBe(1);
    open(configuration, owner).update(setting.key, undefined); expect(localStorage.length).toBe(0);
  });

  it("uses the exact old resource prefix, retains invalid bytes and never copies to a new key", () => {
    const configuration = declaration("project_fixture", {visible: {application: legacy + "outline-visible", resourcePrefix: legacy + "outline-visible:"}});
    localStorage.setItem(legacy + "outline-visible", " false ");
    localStorage.setItem(legacy + "outline-visible:文档:one", " true \n");
    localStorage.setItem(legacy + "outline-visible:bad", "{invalid historical bytes}");
    const bound = open(configuration, "project_fixture");
    expect(bound.inspect("visible", resource("文档:one"))).toMatchObject({value: true, origin: "resource"});
    expect(bound.inspect("visible", resource("bad"))).toMatchObject({value: false, invalidScopes: ["resource"]});
    expect(localStorage.getItem(legacy + "outline-visible:bad")).toBe("{invalid historical bytes}");
    expect(localStorage.getItem(legacy + "outline-visible:文档:one")).toBe(" true \n");
    bound.update("visible", undefined, resource("文档:one")); expect(bound.get("visible", resource("文档:one"))).toBe(false);
    bound.update("visible", true, resource("文档:two"));
    expect(open(configuration, "project_fixture").get("visible", resource("文档:two"))).toBe(true);
    expect(localStorage.getItem(generated + "project_fixture:visible")).toBeNull();
    expect(localStorage.getItem(generated + "project_fixture:visible:resource:文档:two")).toBeNull();
  });

  it.each(["{invalid historical bytes}", "null", '"false"', "{}"])("retains invalid application bytes %# across inspection and reopen", raw => {
    const configuration = declaration("fixture", {visible: {application: legacy + "outline-visible"}});
    localStorage.setItem(legacy + "outline-visible", raw);
    for (const bound of [open(configuration), open(configuration)]) {
      expect(bound.inspect("visible")).toMatchObject({value: true, origin: "default", invalidScopes: ["application"]});
      expect(() => bound.update("visible", "invalid")).toThrow("configuration_value_invalid");
      expect(localStorage.getItem(legacy + "outline-visible")).toBe(raw);
    }
    expect(localStorage.length).toBe(1);
  });

  it.each(["application", "resource"] as const)("fills only a missing %s mapping with the App-assigned address", missing => {
    const configuration = declaration("fixture", {visible: missing === "application" ? {resourcePrefix: legacy + "outline-visible:"} : {application: legacy + "outline-visible"}});
    const bound = open(configuration); bound.update("visible", false); bound.update("visible", true, resource("one"));
    expect(localStorage.getItem(missing === "application" ? generated + "fixture:visible" : legacy + "outline-visible")).toBe("false");
    expect(localStorage.getItem(missing === "resource" ? generated + "fixture:visible:resource:one" : legacy + "outline-visible:one")).toBe("true");
  });

  it("keeps changes/subscriptions and safe read/write diagnostics on the existing Core producer", () => {
    const configuration = declaration("fixture", {visible: {application: legacy + "outline-visible"}});
    const bound = open(configuration), first = vi.fn(), second = vi.fn();
    const leave = bound.subscribe("visible", first), leaveOther = bound.subscribe("visible", second);
    try {
      bound.update("visible", false); bound.update("visible", false); expect(first).toHaveBeenCalledTimes(1);
      leave(); window.dispatchEvent(new StorageEvent("storage", {key: legacy + "outline-visible"}));
      expect(first).toHaveBeenCalledTimes(1); expect(second).toHaveBeenCalledTimes(2);
    } finally {leave(); leaveOther();}
    const denied: Storage = {length: 0, key: () => null, clear() {}, getItem: () => "false",
      setItem: () => {throw new DOMException("synthetic-private-message", "QuotaExceededError");}, removeItem() {}};
    const failed = open(configuration, "fixture", denied), changed = vi.fn(), stop = failed.subscribe("visible", changed);
    try {
      expect(() => failed.update("visible", true)).toThrow("configuration_write_failed");
      try {failed.update("visible", true);} catch (reason) {
        expect(reason).toMatchObject({code: "configuration_write_failed", owner: "fixture", setting: "visible", safeCause: {name: "QuotaExceededError"}});
        expect(String(reason)).not.toContain("synthetic-private-message");
      }
      expect(changed).not.toHaveBeenCalled(); expect(failed.get("visible")).toBe(false);
    } finally {stop();}
    const unreadable = {...denied, getItem: () => {throw new DOMException("synthetic-private-message", "SecurityError");}};
    expect(() => open(configuration, "fixture", unreadable).get("visible")).toThrow("configuration_read_failed");
  });
});

describe("legacy declaration validation without touching storage", () => {
  it.each([null, [], true, "legacy", new Date(), Object.create({visible: {application: legacy + "notes-mode"}})])("rejects non-data legacy tables %#", value => {
    expectInvalid(declaration("fixture", value));
  });
  it.each([null, [], true, "address", {}, {application: undefined}, {resourcePrefix: undefined}, new Date(), Object.create({application: legacy + "notes-mode"})])("rejects malformed mapping %#", value => {
    expectInvalid(declaration("fixture", {visible: value}), "configuration_declaration_invalid", "visible");
  });
  it.each(["other", "__proto__", "constructor", "toString"])("rejects undeclared setting %s including prototype names", key => {
    expectInvalid(declaration("fixture", {[key]: {application: legacy + "notes-mode"}}), "configuration_declaration_invalid", key);
  });
  it.each(["other", "__proto__", "constructor", "toString"])("rejects unknown mapping field %s instead of ignoring it", key => {
    expectInvalid(declaration("fixture", {visible: {application: legacy + "notes-mode", [key]: "ignored"}}), "configuration_declaration_invalid", "visible");
  });
  it.each(["", legacy, legacy + "location", legacy + "chat-open", legacy + "note-tabs", legacy + "notes-mode:new", legacy + "notes-mode\u0000", legacy + "notes-mode\n", legacy + "outline-visible:", generated + "other:visible", "research-assistant:credentials", true, null, 1])("rejects unknown/application-out-of-range address %#", application => {
    expectInvalid(declaration("fixture", {visible: {application}}), "configuration_declaration_invalid", "visible");
  });
  it.each([legacy, legacy + "location:", legacy + "chat-open:", legacy + "notes-", legacy + "notes-mode", legacy + "outline-visible", legacy + "outline-visible:one", generated + "fixture:"])("rejects unknown or overly broad resource prefix %s", resourcePrefix => {
    expectInvalid(declaration("fixture", {visible: {resourcePrefix}}), "configuration_declaration_invalid", "visible");
  });
  it.each([
    {scopes: ["application"], mapping: {resourcePrefix: legacy + "outline-visible:"}},
    {scopes: ["resource"], mapping: {application: legacy + "outline-visible"}},
    {scopes: ["application"], mapping: {application: legacy + "outline-visible", resourcePrefix: legacy + "outline-visible:"}},
  ])("does not silently drop mappings for unsupported scopes %#", ({scopes, mapping}) => {
    expectInvalid(declaration("fixture", {visible: mapping}, [{...visible, scopes: scopes as ConfigurationSetting["scopes"]}]), "configuration_declaration_invalid", "visible");
  });

  it("accepts null-prototype data, snapshots mappings and never uses Object.prototype as a route", () => {
    const mapping = Object.assign(Object.create(null), {application: legacy + "outline-visible"});
    const table = Object.assign(Object.create(null), {visible: mapping});
    const bound = open(declaration("fixture", table)); mapping.application = legacy + "notes-mode";
    bound.update("visible", false); expect(localStorage.getItem(legacy + "outline-visible")).toBe("false");
    expect(localStorage.getItem(legacy + "notes-mode")).toBeNull();
    for (const key of ["constructor", "toString", "hasOwnProperty", "prototype"]) {
      open(declaration("fixture", {}, [{...visible, key}])).update(key, false);
      expect(localStorage.getItem(generated + "fixture:" + key)).toBe("false");
    }
  });

  it.each(["table", "mapping", "declaration"] as const)("rejects getters without invoking them on %s", location => {
    const read = vi.fn(() => {throw new Error("synthetic-private-getter-message");});
    const table: Record<string, unknown> = {visible: {application: legacy + "notes-mode"}}, config = declaration("fixture", table);
    if (location === "table") Object.defineProperty(table, "visible", {enumerable: true, get: read});
    if (location === "mapping") Object.defineProperty(table.visible, "application", {enumerable: true, get: read});
    if (location === "declaration") Object.defineProperty(config, "legacyStorage", {enumerable: true, get: read});
    expectInvalid(config); expect(read).not.toHaveBeenCalled();
  });
  it.each(["symbol", "hidden"] as const)("rejects %s fields in both legacy records", kind => {
    for (const target of ["table", "mapping"] as const) {
      const mapping = {application: legacy + "notes-mode"}, table = {visible: mapping};
      Object.defineProperty(target === "table" ? table : mapping, kind === "symbol" ? Symbol("extra") : "extra", {value: true, enumerable: kind === "symbol"});
      expectInvalid(declaration("fixture", table));
    }
  });
  it("rejects an inherited legacy declaration", () => {
    expectInvalid(Object.assign(Object.create({legacyStorage: {visible: {application: legacy + "notes-mode"}}}), {owner: "fixture", settings: [visible]}));
  });

  it("retains Core's owner, key, schema, default and scope diagnostics", () => {
    expectInvalid(declaration("another"), "configuration_owner_mismatch");
    expectInvalid(declaration("fixture", undefined, [visible, visible]), "configuration_key_conflict", "visible");
    expectInvalid(declaration("fixture", undefined, [{...visible, key: "__proto__"}]), "configuration_key_conflict", "__proto__");
    for (const change of [{defaultValue: "invalid"}, {schema: {type: "string", enum: ["same", "same"]}, defaultValue: "same"}, {scopes: []}, {scopes: ["application", "application"]}, {scopes: ["unknown"]}, {effect: "deferred"}]) {
      expectInvalid(declaration("fixture", undefined, [{...visible, ...change} as ConfigurationSetting]), "configuration_declaration_invalid", "visible");
    }
    for (const value of [null, [], {owner: "fixture", settings: [null]}, {owner: "fixture", settings: [{...visible, scopes: null}]}]) expectInvalid(value);
  });

  it("rejects duplicate exact addresses within an owner and across owners with the original Core error", () => {
    const mapping = {application: legacy + "notes-mode"};
    expectInvalid(declaration("fixture", {visible: mapping, other: mapping}, [visible, {...visible, key: "other"}]), "configuration_storage_conflict", "other");
    const first = plugin("fixture", declaration("fixture", {visible: mapping}));
    const other = plugin("other", declaration("other", {visible: mapping}));
    expect(() => bindRuntimePluginConfigurations(localStorage, [first, other])).toThrow("configuration_storage_conflict");
    expect(() => bindRuntimePluginConfigurations(localStorage, [plugin(), plugin()])).toThrow("configuration_owner_conflict");
    expect(localStorage.length).toBe(0);
  });
  it("rejects overlapping resource claims while keeping the existing exact application plus resource pair valid", () => {
    const first = plugin("fixture", declaration("fixture", {visible: {resourcePrefix: legacy + "outline-visible:"}}));
    const second = plugin("other", declaration("other", {visible: {resourcePrefix: legacy + "outline-visible:"}}));
    expect(() => bindRuntimePluginConfigurations(localStorage, [first, second])).toThrow("configuration_storage_conflict");
    expect(() => open(declaration("fixture", {visible: {application: legacy + "outline-visible", resourcePrefix: legacy + "outline-visible:"}}))).not.toThrow();
    expect(localStorage.length).toBe(0);
  });
  it("does not claim cross-owner authorization: an unclaimed historical address can be declared by another ID", () => {
    // Shared old keys contain no trustworthy owner metadata. This is a stated
    // limitation, not a test asserting that such a declaration is authorized.
    localStorage.setItem(legacy + "notes-mode", "false");
    expect(open(declaration("other", {visible: {application: legacy + "notes-mode"}}), "other").get("visible")).toBe(false);
    expect(localStorage.getItem(legacy + "notes-mode")).toBe("false");
  });
});
