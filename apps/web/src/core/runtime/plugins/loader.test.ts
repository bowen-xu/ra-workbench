import {describe, expect, it, vi} from "vitest";
import {PluginPackageError, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import {BuiltinPluginCompositionError} from "@research-assistant/workbench-sdk/composition";
import {createRuntimePluginLoader, resolveRuntimePluginDiscovery, RuntimePluginLoadError} from "./loader";

function manifest(id = "notes_fixture", overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    formatVersion: 1, id, version: "1.0.0", apiVersion: 1,
    entry: "assets/entry.js", styles: ["assets/entry.css"], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []},
    ...overrides,
  };
}

function key(index: number): string { return index.toString(16).padStart(64, "0"); }
function catalog(...manifests: readonly unknown[]): unknown {
  return {packages: manifests.map((value, index) => ({packageKey: key(index + 1), manifest: value}))};
}
function setup(input: unknown) {
  const activate = vi.fn();
  const module = {activate};
  const gateway = {discover: vi.fn(async (): Promise<unknown> => input)};
  const importModule = vi.fn(async (_url: string): Promise<unknown> => module);
  return {activate, module, gateway, importModule,
    loader: createRuntimePluginLoader({gateway, importModule, coreCapabilities: []})};
}

it("rejects a new guarded-note consumer before import on an old host, while accepting an old package", async () => {
  const required = {id: "core.notes.guarded-page-actions", version: 1, provider: "core"};
  const current = manifest("new_reader", {consumes: {required: [required], optional: []}});
  const oldHost = setup(catalog(current));
  await expect(oldHost.loader.load()).rejects.toMatchObject({code: "plugin_capability_missing", diagnostic: {capabilityId: required.id}});
  expect(oldHost.importModule).not.toHaveBeenCalled();
  const importModule = vi.fn(async () => ({activate() {}}));
  const newHost = createRuntimePluginLoader({gateway: {discover: async () => catalog(manifest("old_reader"), current)},
    importModule, coreCapabilities: [required]});
  expect((await newHost.load()).plugins.map(plugin => plugin.manifest.id)).toEqual(["old_reader", "new_reader"]);
  expect(importModule).toHaveBeenCalledTimes(2);
});

it("rejects an exact transport consumer before evaluating it on an old host", async () => {
  const required = {id: "core.plugin-transport.exact-json", version: 1, provider: "core"};
  const candidate = manifest("exact_fixture", {consumes: {required: [required], optional: []}});
  const oldHost = setup(catalog(candidate));
  await expect(oldHost.loader.load()).rejects.toMatchObject({code: "plugin_capability_missing", diagnostic: {capabilityId: required.id}});
  expect(oldHost.importModule).not.toHaveBeenCalled();
  const importModule = vi.fn(async () => ({activate() {}}));
  const newHost = createRuntimePluginLoader({gateway: {discover: async () => catalog(candidate)}, importModule, coreCapabilities: [required]});
  expect((await newHost.load()).plugins).toHaveLength(1); expect(importModule).toHaveBeenCalledOnce();
});

it("accepts an empty catalog without importing or activating code", async () => {
  const state = setup(catalog());
  expect(await state.loader.load()).toEqual({plugins: [], bindings: [], unavailableOptional: []});
  expect(state.importModule).not.toHaveBeenCalled();
  expect(state.activate).not.toHaveBeenCalled();
});

it("imports validated same-origin resources in dependency order without activating or mounting CSS", async () => {
  const consumer = manifest("consumer", {dependencies: {required: [{id: "provider", apiVersion: 1}], optional: []}});
  const state = setup(catalog(consumer, manifest("provider")));
  const result = await state.loader.load();
  expect(result.plugins.map(plugin => plugin.manifest.id)).toEqual(["provider", "consumer"]);
  expect(result.plugins.map(plugin => plugin.packageKey)).toEqual([key(2), key(1)]);
  expect(state.importModule.mock.calls.map(([url]) => url)).toEqual([
    `ra-workbench://app/plugins/${key(2)}/assets/entry.js`, `ra-workbench://app/plugins/${key(1)}/assets/entry.js`,
  ]);
  expect(result.plugins.map(plugin => plugin.styles)).toEqual([
    [`ra-workbench://app/plugins/${key(2)}/assets/entry.css`], [`ra-workbench://app/plugins/${key(1)}/assets/entry.css`],
  ]);
  expect(result.plugins[0]?.module).toBe(state.module);
  expect(state.activate).not.toHaveBeenCalled();
});

describe("validates the whole catalog before evaluating any entry", () => {
  const cases: readonly [string, readonly unknown[], Record<string, unknown>,
    typeof PluginPackageError | typeof BuiltinPluginCompositionError][] = [
    ["manifest version", [manifest("valid"), manifest("bad", {formatVersion: 4})],
      {code: "plugin_manifest_invalid", pluginId: "bad", field: "formatVersion"}, PluginPackageError],
    ["duplicate identity", [manifest("duplicate"), manifest("duplicate")],
      {code: "plugin_duplicate_id", pluginId: "duplicate"}, BuiltinPluginCompositionError],
    ["API version", [manifest("valid"), manifest("bad", {apiVersion: 2})],
      {code: "plugin_api_incompatible", pluginId: "bad", expectedVersion: 1, actualVersion: 2}, PluginPackageError],
    ["shared UI runtime", [manifest("valid"), manifest("bad", {uiRuntime: "react@other"})],
      {code: "plugin_ui_runtime_incompatible", pluginId: "bad", expectedVersion: WORKBENCH_UI_RUNTIME, actualVersion: "react@other"}, PluginPackageError],
    ["missing required dependency", [manifest("consumer", {
      dependencies: {required: [{id: "absent", apiVersion: 1}], optional: []},
    })], {code: "plugin_dependency_missing", pluginId: "consumer", dependencyId: "absent"}, BuiltinPluginCompositionError],
    ["incompatible required dependency", [manifest("consumer", {
      dependencies: {required: [{id: "provider", apiVersion: 2}], optional: []},
    }), manifest("provider")], {code: "plugin_dependency_incompatible", pluginId: "consumer", dependencyId: "provider",
      expectedVersion: 2, actualVersion: 1}, BuiltinPluginCompositionError],
    ["dependency cycle", [manifest("consumer", {
      dependencies: {required: [{id: "provider", apiVersion: 1}], optional: []},
    }), manifest("provider", {dependencies: {required: [{id: "consumer", apiVersion: 1}], optional: []}})],
    {code: "plugin_dependency_cycle", pluginId: "consumer", cycle: ["consumer", "provider", "consumer"]}, BuiltinPluginCompositionError],
    ["missing required capability", [manifest("consumer", {consumes: {required: [{id: "catalog", version: 1}], optional: []}})],
      {code: "plugin_capability_missing", pluginId: "consumer", capabilityId: "catalog"}, BuiltinPluginCompositionError],
    ["incompatible required capability", [manifest("consumer", {consumes: {
      required: [{id: "catalog", version: 2, provider: "provider"}], optional: [],
    }}), manifest("provider", {provides: [{id: "catalog", version: 1}]})],
    {code: "plugin_capability_incompatible", pluginId: "consumer", capabilityId: "catalog", provider: "provider",
      expectedVersion: 2, actualVersion: 1}, BuiltinPluginCompositionError],
    ["ambiguous providers", [manifest("consumer", {consumes: {required: [{id: "catalog", version: 1}], optional: []}}),
      manifest("first", {provides: [{id: "catalog", version: 1}]}), manifest("second", {provides: [{id: "catalog", version: 1}]})],
    {code: "plugin_capability_ambiguous", pluginId: "consumer", capabilityId: "catalog"}, BuiltinPluginCompositionError],
  ];
  it.each(cases)("rejects %s with the shared SDK diagnostic", async (_label, manifests, diagnostic, errorClass) => {
    const state = setup(catalog(...manifests));
    const result = state.loader.load();
    await expect(result).rejects.toBeInstanceOf(errorClass);
    await expect(result).rejects.toMatchObject({diagnostic});
    expect(state.importModule).not.toHaveBeenCalled();
  });
});

it("preserves optional absence and never substitutes an unrelated named provider", async () => {
  const state = setup(catalog(manifest("consumer", {
    dependencies: {required: [], optional: [{id: "absent", apiVersion: 1}]},
    consumes: {required: [], optional: [{id: "catalog", version: 1, provider: "absent"}]},
  }), manifest("unrelated", {provides: [{id: "catalog", version: 1}]})));
  const result = await state.loader.load();
  expect(result.bindings).toEqual([]);
  expect(result.unavailableOptional).toEqual([
    {code: "plugin_dependency_missing", pluginId: "consumer", dependencyId: "absent"},
    {code: "plugin_capability_missing", pluginId: "consumer", capabilityId: "catalog", provider: "absent"},
  ]);
  expect(state.importModule).toHaveBeenCalledTimes(2);
  expect(state.activate).not.toHaveBeenCalled();
});

it("uses the original explicit capability provider selection and Core capabilities", async () => {
  const state = setup(catalog(manifest("consumer", {consumes: {required: [
    {id: "catalog", version: 1, provider: "second"}, {id: "notes", version: 1, provider: "core"},
  ], optional: []}}), manifest("first", {provides: [{id: "catalog", version: 1}]}),
  manifest("second", {provides: [{id: "catalog", version: 1}]})));
  const loader = createRuntimePluginLoader({...state, coreCapabilities: [{id: "notes", version: 1}]});
  expect((await loader.load()).bindings).toEqual([
    {pluginId: "consumer", capabilityId: "catalog", version: 1, provider: "second"},
    {pluginId: "consumer", capabilityId: "notes", version: 1, provider: "core"},
  ]);
});

it("still rejects ambiguous optional capabilities before import", async () => {
  const state = setup(catalog(manifest("consumer", {consumes: {required: [], optional: [{id: "catalog", version: 1}]}}),
    manifest("first", {provides: [{id: "catalog", version: 1}]}), manifest("second", {provides: [{id: "catalog", version: 1}]})));
  await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_capability_ambiguous"});
  expect(state.importModule).not.toHaveBeenCalled();
});

const unsafePaths = ["/entry.js", "../entry.js", "assets/../entry.js", "./entry.js", "assets//entry.js",
  "https://host/entry.js", "//host/entry.js", "C:\\entry.js", "assets/%2e%2e/entry.js", "entry.js?x", "entry.js#x", "entry\0.js"];
it.each(unsafePaths)("rejects package resource path %j through the SDK decoder", async path => {
  for (const overrides of [{entry: path}, {styles: [path]}]) {
    const state = setup(catalog(manifest("valid"), manifest("bad", overrides)));
    await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_manifest_invalid", diagnostic: {pluginId: "bad"}});
    expect(state.importModule).not.toHaveBeenCalled();
  }
});

const invalidDiscoveries: readonly [string, unknown, string][] = [
  ["null", null, "discovery"], ["array", [], "discovery"], ["missing packages", {}, "packages"],
  ["non-array packages", {packages: {}}, "packages"], ["invalid record", {packages: [null]}, "packages[0]"],
  ["URL key", {packages: [{packageKey: "https://host", manifest: manifest()}]}, "packages[0].packageKey"],
  ["short key", {packages: [{packageKey: "f".repeat(63), manifest: manifest()}]}, "packages[0].packageKey"],
  ["uppercase key", {packages: [{packageKey: "A".repeat(64), manifest: manifest()}]}, "packages[0].packageKey"],
  ["duplicate key", {packages: [{packageKey: key(1), manifest: manifest("first")},
    {packageKey: key(1), manifest: manifest("second")}]}, "packages[1].packageKey"],
];
it.each(invalidDiscoveries)("rejects %s at the discovery boundary", async (_label, input, field) => {
  const state = setup(input);
  await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_discovery_invalid", diagnostic: {
    pluginId: "<discovery>", field, expected: expect.any(String), actual: expect.any(String),
  }});
  expect(state.importModule).not.toHaveBeenCalled();
});

it("retains the original duplicate ID diagnostic for identical copied package hashes", async () => {
  const state = setup({packages: [
    {packageKey: key(1), manifest: manifest()}, {packageKey: key(1), manifest: manifest()},
  ]});
  const attempt = state.loader.load();
  await expect(attempt).rejects.toBeInstanceOf(BuiltinPluginCompositionError);
  await expect(attempt).rejects.toMatchObject({code: "plugin_duplicate_id", diagnostic: {pluginId: "notes_fixture"}});
  expect(state.importModule).not.toHaveBeenCalled();
});

it.each([
  [null, "module", "null"], [[], "module", "array"], [{}, "activate", "undefined"],
  [{activate: "not callable"}, "activate", "string"], [{activate() {}, deactivate: true}, "deactivate", "boolean"],
] as const)("rejects an invalid module namespace %j without activation", async (module, field, actual) => {
  const state = setup(catalog(manifest()));
  state.importModule.mockResolvedValue(module);
  await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_module_invalid", diagnostic: {
    pluginId: "notes_fixture", packageKey: key(1), field, actual,
  }});
  expect(state.activate).not.toHaveBeenCalled();
});

it("retains discovery failure as the cause without exposing its raw message", async () => {
  const state = setup(catalog());
  const cause = new Error("transport detail");
  state.gateway.discover.mockRejectedValueOnce(cause);
  const result = state.loader.load();
  await expect(result).rejects.toBeInstanceOf(RuntimePluginLoadError);
  await expect(result).rejects.toMatchObject({code: "plugin_discovery_failed", cause});
  await expect(result).rejects.not.toThrow("transport detail");
  expect(state.importModule).not.toHaveBeenCalled();
});

it("retains import failure identity/cause and permits an explicit rescan retry", async () => {
  const state = setup(catalog(manifest()));
  const cause = new Error("module network detail");
  state.importModule.mockRejectedValueOnce(cause);
  await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_import_failed", cause, diagnostic: {
    pluginId: "notes_fixture", packageKey: key(1),
  }});
  expect((await state.loader.load()).plugins).toHaveLength(1);
  expect(state.importModule).toHaveBeenCalledTimes(2);
  expect(state.activate).not.toHaveBeenCalled();
});

it("coalesces concurrent scans, then rescans while reusing the same content-addressed module", async () => {
  const state = setup(catalog(manifest()));
  let release: ((value: unknown) => void) | undefined;
  state.gateway.discover.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const first = state.loader.load(), concurrent = state.loader.load();
  expect(first).toBe(concurrent);
  expect(state.gateway.discover).toHaveBeenCalledTimes(1);
  expect(state.importModule).not.toHaveBeenCalled();
  if (!release) throw new Error("Discovery did not start");
  release(catalog(manifest()));
  const result = await first;
  const rescanned = await state.loader.load();
  expect(state.gateway.discover).toHaveBeenCalledTimes(2);
  expect(state.importModule).toHaveBeenCalledTimes(1);
  expect(rescanned.plugins[0]?.module).toBe(result.plugins[0]?.module);
});

it("revalidates rescans before cached modules can mask a newly incompatible catalog", async () => {
  const state = setup(catalog(manifest()));
  await state.loader.load();
  state.gateway.discover.mockResolvedValueOnce(catalog(manifest(), manifest("bad", {apiVersion: 2})));
  await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_api_incompatible"});
  expect(state.importModule).toHaveBeenCalledTimes(1);
});

it("drops records for absent packages and treats a changed package hash as a new module", async () => {
  const state = setup(catalog(manifest()));
  await state.loader.load();
  state.gateway.discover.mockResolvedValueOnce(catalog());
  await state.loader.load();
  await state.loader.load();
  state.gateway.discover.mockResolvedValueOnce({packages: [{packageKey: key(3), manifest: manifest()}]});
  await state.loader.load();
  expect(state.importModule.mock.calls.map(([url]) => url)).toEqual([
    `ra-workbench://app/plugins/${key(1)}/assets/entry.js`, `ra-workbench://app/plugins/${key(1)}/assets/entry.js`, `ra-workbench://app/plugins/${key(3)}/assets/entry.js`,
  ]);
});

function nativeManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const {entry: _entry, styles: _styles, uiRuntime: _uiRuntime, ...metadata} = manifest("project_fixture");
  return {...metadata, formatVersion: 2,
    native: {protocolVersion: 1, os: "macos", arch: "aarch64", entry: "native/editor-host"},
    provides: [{id: "writing.import-preview", version: 1}], ...overrides};
}

it("preflights native packages through the same dependency and capability resolver without importing code", async () => {
  const consumer = manifest("consumer", {
    dependencies: {required: [{id: "project_fixture", apiVersion: 1}], optional: []},
    consumes: {required: [{id: "writing.import-preview", version: 1, provider: "project_fixture"}], optional: []},
  });
  const input = catalog(consumer, nativeManifest());
  const resolved = resolveRuntimePluginDiscovery(input, []);
  expect(resolved.packages.map(pkg => [pkg.packageKey, pkg.manifest.id])).toEqual([
    [key(2), "project_fixture"], [key(1), "consumer"],
  ]);
  expect(resolved.packages[0]?.manifest.native?.entry).toBe("native/editor-host");
  expect(resolved.bindings).toEqual([
    {pluginId: "consumer", capabilityId: "writing.import-preview", version: 1, provider: "project_fixture"},
  ]);
  const state = setup(input);
  const loaded = await state.loader.load();
  expect(loaded.plugins.map(plugin => plugin.manifest.id)).toEqual(["consumer"]);
  expect(loaded.bindings).toEqual(resolved.bindings);
  expect(state.importModule.mock.calls.map(([url]) => url)).toEqual([`ra-workbench://app/plugins/${key(1)}/assets/entry.js`]);
  expect(state.activate).not.toHaveBeenCalled();
});

it("does not invent an ESM import or activation for a native-only catalog", async () => {
  const state = setup(catalog(nativeManifest()));
  expect(await state.loader.load()).toEqual({plugins: [], bindings: [], unavailableOptional: []});
  expect(state.importModule).not.toHaveBeenCalled();
  expect(state.activate).not.toHaveBeenCalled();
});

it("imports a combined package's genuine frontend once while preserving its native declaration", async () => {
  const state = setup(catalog(nativeManifest({entry: "editor.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME})));
  const result = await state.loader.load();
  expect(result.plugins[0]?.manifest.native?.entry).toBe("native/editor-host");
  expect(result.plugins[0]?.entryUrl).toBe(`ra-workbench://app/plugins/${key(1)}/editor.js`);
  expect(state.importModule).toHaveBeenCalledTimes(1);
  expect(state.activate).not.toHaveBeenCalled();
});

it.each([
  [nativeManifest({native: {protocolVersion: 3, os: "macos", arch: "aarch64", entry: "native/host"}}),
    "plugin_native_protocol_incompatible"],
  [nativeManifest({native: {protocolVersion: 1, os: "macos", arch: "aarch64", entry: "../host"}}),
    "plugin_manifest_invalid"],
  [nativeManifest({dependencies: {required: [{id: "missing", apiVersion: 1}], optional: []}}),
    "plugin_dependency_missing"],
] as const)("rejects an invalid native package before evaluating any frontend", async (native, code) => {
  const state = setup(catalog(manifest("valid"), native));
  await expect(state.loader.load()).rejects.toMatchObject({code, diagnostic: {pluginId: "project_fixture"}});
  expect(state.importModule).not.toHaveBeenCalled();
});

describe("isolateFailures", () => {
  function isolated(input: unknown) {
    const state = setup(input);
    return {...state, loader: createRuntimePluginLoader({
      gateway: state.gateway, importModule: state.importModule, coreCapabilities: [], isolateFailures: true,
    })};
  }
  const requiring = (id: string, provider: string) => manifest(id, {
    dependencies: {required: [{id: provider, apiVersion: 1}], optional: []},
  });
  const imported = (state: ReturnType<typeof setup>) => state.importModule.mock.calls.map(([url]) => url as string);
  const reports = (result: Awaited<ReturnType<ReturnType<typeof isolated>["loader"]["load"]>>) =>
    (result.failures ?? []).map(failure => [failure.pluginId, (failure.error as RuntimePluginLoadError).code]);

  it("loads healthy plugins when another manifest is invalid and names only that plugin", async () => {
    const state = isolated(catalog(manifest("healthy"), manifest("broken", {apiVersion: 2})));
    const result = await state.loader.load();
    expect(result.plugins.map(plugin => plugin.manifest.id)).toEqual(["healthy"]);
    expect(reports(result)).toEqual([["broken", "plugin_api_incompatible"]]);
    expect(result.failures?.[0]).toMatchObject({pluginId: "broken", packageKey: key(2)});
    expect(result.failures?.[0]?.error).toMatchObject({diagnostic: {pluginId: "broken", expectedVersion: 1, actualVersion: 2}});
    expect(imported(state)).toEqual([`ra-workbench://app/plugins/${key(1)}/assets/entry.js`]);
    expect(state.activate).not.toHaveBeenCalled();
  });

  it("isolates an import failure and blocks its required dependents without touching independent plugins", async () => {
    const state = isolated(catalog(manifest("healthy"), requiring("consumer", "provider"), manifest("provider")));
    const cause = new TypeError("provider module evaluation failed");
    state.importModule.mockImplementation(async (url: string) => {
      if (url.includes(key(3))) throw cause;
      return state.module;
    });
    const result = await state.loader.load();
    expect(result.plugins.map(plugin => plugin.manifest.id)).toEqual(["healthy"]);
    expect(reports(result)).toEqual([["provider", "plugin_import_failed"], ["consumer", "plugin_dependency_failed"]]);
    expect(result.failures?.[0]?.error).toMatchObject({diagnostic: {pluginId: "provider", packageKey: key(3)}, cause});
    expect(result.failures?.[1]?.error).toMatchObject({code: "plugin_dependency_failed",
      diagnostic: {pluginId: "consumer", packageKey: key(2), field: "provider"}, cause: result.failures?.[0]?.error});
    expect(imported(state)).toHaveLength(2);
    expect(imported(state)).toEqual(expect.arrayContaining([
      `ra-workbench://app/plugins/${key(1)}/assets/entry.js`, `ra-workbench://app/plugins/${key(3)}/assets/entry.js`,
    ]));
  });

  it("prunes composition failures one plugin at a time and keeps unrelated plugins", async () => {
    const state = isolated(catalog(
      manifest("cycle_a", {dependencies: {required: [{id: "cycle_b", apiVersion: 1}], optional: []}}),
      manifest("cycle_b", {dependencies: {required: [{id: "cycle_a", apiVersion: 1}], optional: []}}),
      manifest("orphan", {dependencies: {required: [{id: "absent", apiVersion: 1}], optional: []}}),
      manifest("healthy"),
    ));
    const result = await state.loader.load();
    expect(result.plugins.map(plugin => plugin.manifest.id)).toEqual(["healthy"]);
    expect((result.failures ?? []).map(failure => failure.pluginId).sort()).toEqual(["cycle_a", "cycle_b", "orphan"]);
    expect((result.failures ?? []).map(failure => (failure.error as RuntimePluginLoadError).code).sort()).toEqual([
      "plugin_dependency_cycle", "plugin_dependency_missing", "plugin_dependency_missing",
    ]);
    expect(imported(state)).toEqual([`ra-workbench://app/plugins/${key(4)}/assets/entry.js`]);
  });

  it("isolates duplicate ids and a duplicated package key while loading each distinct healthy package once", async () => {
    const state = isolated({packages: [
      {packageKey: key(1), manifest: manifest("healthy")},
      {packageKey: key(2), manifest: manifest("twin")}, {packageKey: key(3), manifest: manifest("twin")},
      {packageKey: key(4), manifest: manifest("copied")}, {packageKey: key(4), manifest: manifest("copied")},
    ]});
    const result = await state.loader.load();
    expect(result.plugins.map(plugin => [plugin.manifest.id, plugin.packageKey])).toEqual([["healthy", key(1)], ["copied", key(4)]]);
    const fields = (result.failures ?? []).map(failure => {
      const {code, pluginId, field, actual} = (failure.error as RuntimePluginLoadError).diagnostic;
      return [pluginId, code, field, actual];
    });
    expect(fields).toEqual([["copied", "plugin_discovery_invalid", "packages[4].packageKey", "duplicate"],
      ["twin", "plugin_discovery_invalid", "id", "duplicate"], ["twin", "plugin_discovery_invalid", "id", "duplicate"]]);
    expect(imported(state)).toHaveLength(2);
    expect(imported(state)).toEqual(expect.arrayContaining([
      `ra-workbench://app/plugins/${key(1)}/assets/entry.js`, `ra-workbench://app/plugins/${key(4)}/assets/entry.js`,
    ]));
  });

  it("isolates one malformed discovery entry and keeps only bindings whose provider and consumer survived", async () => {
    const state = isolated({packages: [null, {packageKey: key(1), manifest: manifest("healthy_consumer", {
      consumes: {required: [{id: "catalog", version: 1}], optional: []}})}, {packageKey: key(2), manifest: manifest("catalog_provider", {
      provides: [{id: "catalog", version: 1}]})}, {packageKey: key(3), manifest: manifest("broken", {apiVersion: 2})}]});
    const result = await state.loader.load();
    expect(result.plugins.map(plugin => plugin.manifest.id).sort()).toEqual(["catalog_provider", "healthy_consumer"]);
    expect(result.bindings).toEqual([{pluginId: "healthy_consumer", capabilityId: "catalog", version: 1, provider: "catalog_provider"}]);
    expect(reports(result)).toEqual([["packages[0]", "plugin_discovery_invalid"], ["broken", "plugin_api_incompatible"]]);
  });

  it("still fails the whole scan when the discovery envelope itself is unusable", async () => {
    const state = isolated(catalog(manifest()));
    state.gateway.discover.mockRejectedValueOnce(new Error("transport detail"));
    await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_discovery_failed"});
    state.gateway.discover.mockResolvedValueOnce({packages: {}});
    await expect(state.loader.load()).rejects.toMatchObject({code: "plugin_discovery_invalid"});
    expect(state.importModule).not.toHaveBeenCalled();
  });

  it("retries an isolated import failure on a later scan and clears its report", async () => {
    const state = isolated(catalog(manifest("flaky"), manifest("healthy")));
    state.importModule.mockImplementation(async (url: string) => {
      if (url.includes(key(1))) throw new Error("temporary");
      return state.module;
    });
    expect(reports(await state.loader.load())).toEqual([["flaky", "plugin_import_failed"]]);
    state.importModule.mockImplementation(async () => state.module);
    const retried = await state.loader.load();
    expect(retried.failures).toBeUndefined();
    expect(retried.plugins.map(plugin => plugin.manifest.id).sort()).toEqual(["flaky", "healthy"]);
    expect(imported(state)).toEqual([key(1), key(2), key(1)].map(index => `ra-workbench://app/plugins/${index}/assets/entry.js`));
  });
});


it("refuses a conversation bindings consumer on older and preview hosts before import", async () => {
  const required = {id: "core.agent.conversation-bindings", version: 1, provider: "core"};
  const candidate = manifest("binding_fixture", {consumes: {required: [required], optional: []}});
  const oldHost = setup(catalog(candidate));
  await expect(oldHost.loader.load()).rejects.toMatchObject({code: "plugin_capability_missing", diagnostic: {capabilityId: required.id}});
  expect(oldHost.importModule).not.toHaveBeenCalled();
  const imported = vi.fn(async () => ({activate() {}}));
  const newHost = createRuntimePluginLoader({gateway: {discover: async () => catalog(manifest("old_fixture"), candidate)},
    importModule: imported, coreCapabilities: [required]});
  expect((await newHost.load()).plugins.map(plugin => plugin.manifest.id)).toEqual(["old_fixture", "binding_fixture"]);
  expect(imported).toHaveBeenCalledTimes(2);
});

it("requires the resolution capability before loading a plugin that uses the new query", async () => {
  const required = {id:"core.agent.conversation-binding-resolutions",version:1,provider:"core"};
  const candidate = manifest("resolution_fixture",{consumes:{required:[required],optional:[]}});
  const older = setup(catalog(candidate));
  await expect(older.loader.load()).rejects.toMatchObject({code:"plugin_capability_missing",diagnostic:{capabilityId:required.id}});
  expect(older.importModule).not.toHaveBeenCalled();
  const imported = vi.fn(async()=>({activate() {}}));
  const current = createRuntimePluginLoader({gateway:{discover:async()=>catalog(manifest("old_fixture"),candidate)},importModule:imported,coreCapabilities:[required]});
  expect((await current.load()).plugins.map(plugin=>plugin.manifest.id)).toEqual(["old_fixture","resolution_fixture"]);
});

it("imports independent plugins concurrently by topological wave while waiting for required providers", async () => {
  const alpha = manifest("alpha");
  const beta = manifest("beta");
  const dependent = manifest("dependent", {dependencies: {required: [{id: "alpha", apiVersion: 1}], optional: []}});
  let inFlight = 0;
  let maxInFlight = 0;
  const started: string[] = [];
  const resolvers = new Map<string, () => void>();
  const importModule = vi.fn(async (url: string) => {
    started.push(url);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise<void>(resolve => { resolvers.set(url, resolve); });
    inFlight -= 1;
    return {activate() {}};
  });
  const loader = createRuntimePluginLoader({gateway: {discover: async () => catalog(alpha, beta, dependent)}, importModule, coreCapabilities: []});
  const loading = loader.load();
  await vi.waitFor(() => expect(started).toHaveLength(2));
  expect(maxInFlight).toBe(2);
  expect(started.every(url => !url.includes(key(3)))).toBe(true);
  for (const resolve of [...resolvers.values()]) resolve();
  await vi.waitFor(() => expect(started).toHaveLength(3));
  resolvers.get(started[2]!)?.();
  const result = await loading;
  expect(result.plugins.map(plugin => plugin.manifest.id)).toEqual(["alpha", "beta", "dependent"]);
});
