// @vitest-environment happy-dom
import {act, forwardRef, memo} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {decodePluginManifest, hasPluginFrontend, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginBoundSessionProps, PluginSessionOwnerProps, PluginViewContribution, RuntimePluginModule} from "@research-assistant/workbench-sdk/activation";
import type {LoadedRuntimePlugin, RuntimePluginLoadResult} from "../../../core/runtime/plugins/loader";
import {usePluginConfiguration} from "../../../core/configuration/ConfigurationProvider";
import {coreAgentExtensionFacets, useAgentExtensions} from "../../../core/extensions/AgentExtensionProvider";
import {createRuntimePluginWorkbench} from "./runtimePluginWorkbench";

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];
beforeEach(() => localStorage.clear());
afterEach(async () => {for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.replaceChildren();});
const key = "a".repeat(64);
const base = (id: string): PluginViewContribution => ({id, title: id, render: () => null});
function loaded(activate: RuntimePluginModule["activate"], kinds: unknown = [{kind: "sample.item"}], packaged = true): LoadedRuntimePlugin {
  const manifest = decodePluginManifest({formatVersion: 3, id: "sample_plugin", version: "1.0.0", apiVersion: 1,
    entry: "entry.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME, dependencies: {required: [], optional: []},
    provides: [], consumes: {required: [], optional: []}, agent: {submissionKinds: kinds}});
  if (!hasPluginFrontend(manifest)) throw new Error("frontend missing");
  return {manifest, ...(packaged ? {packageKey: key} : {}), entryUrl: "/fixture/entry.js", styles: [], module: {activate}};
}
const catalog = (plugin: LoadedRuntimePlugin): RuntimePluginLoadResult => ({plugins: [plugin],
  bindings: ["core.agent.skills", "core.agent.tools", "core.agent.mcp"].map(capabilityId =>
    ({pluginId: plugin.manifest.id, capabilityId, provider: "core", version: 1})), unavailableOptional: []});
function setup() {
  const workbench = createRuntimePluginWorkbench({storage: localStorage});
  const prepareClose = vi.fn(async () => true); workbench.attachNavigation({open: async () => {}, prepareClose});
  return {workbench, prepareClose};
}
const Session = () => null, Runtime = () => null;

it("publishes immutable copies without executing components and preserves one scoped Runtime", async () => {
  const {workbench} = setup(), observed: PluginSessionOwnerProps[] = [], seen: {owner: string; config: unknown}[] = [];
  const calls = {runtime: vi.fn(), session: vi.fn()};
  const configuration = {owner: "sample_plugin", settings: [{key: "shown", defaultValue: true,
    schema: {type: "boolean" as const}, scopes: ["application" as const], effect: "immediate" as const}]};
  const check = () => {const facets = useAgentExtensions(), config = usePluginConfiguration();
    expect(facets.skills).toBe(coreAgentExtensionFacets.skills); seen.push({owner: facets.owner, config});};
  function Owner(props: PluginSessionOwnerProps) {calls.runtime(); observed.push(props); check(); return null;}
  function SessionComponent(_props: PluginBoundSessionProps) {calls.session(); check(); return null;}
  const source = {kind: "sample.item", Session: SessionComponent};
  const sessions = [source], owner = {Runtime: Owner}, writing = {Runtime: Owner, Session};
  const selected = loaded(context => {context.registerView({...base("sample"), sourceRole: "editor", writing, sessionOwner: owner, sessions});});
  await workbench.activate(catalog({...selected, module: {...selected.module, configuration}}));
  const entry = workbench.views.getSnapshot()[0]!;
  expect(calls.runtime).not.toHaveBeenCalled(); expect(calls.session).not.toHaveBeenCalled();
  expect(entry.sessionOwner?.Runtime).toBe(entry.writing?.Runtime);
  expect(Object.isFrozen(entry.sessionOwner)).toBe(true); expect(Object.isFrozen(entry.sessions)).toBe(true); expect(Object.isFrozen(entry.sessions?.[0])).toBe(true);
  source.kind = "mutated"; sessions.length = 0; owner.Runtime = () => null;
  expect(entry.sessions?.[0]?.kind).toBe("sample.item");
  const div = document.createElement("div"), root = createRoot(div); roots.push(root); document.body.append(div);
  const Owned = entry.sessionOwner!.Runtime, Bound = entry.sessions![0]!.Session;
  const onReady = vi.fn(() => () => {}), callerDisabled = () => false, callerSubscribe = () => () => {};
  await act(async () => root.render(<><Owned onReady={onReady} isDisabled={callerDisabled} subscribe={callerSubscribe}/>
    <Bound binding={{kind: "sample.item", resourceId: "item"}} id="conversation" title="Title" archived={false} open
      onOpenChange={() => {}} headerControls={null} onRenamed={() => {}}/></>));
  expect(calls.runtime).toHaveBeenCalledOnce(); expect(calls.session).toHaveBeenCalledOnce();
  expect(seen.map(value => value.owner)).toEqual(["sample_plugin", "sample_plugin"]);
  expect(seen[0]?.config).toBe(seen[1]?.config);
  expect(observed[0]?.isDisabled).not.toBe(callerDisabled); expect(observed[0]?.subscribe).not.toBe(callerSubscribe);
  await act(async () => root.unmount()); roots.pop(); await workbench.deactivate("sample_plugin");
});

it("accepts memo and forwardRef contributions without invoking their render", async () => {
  const {workbench} = setup(), session = vi.fn((_props: PluginBoundSessionProps) => null), runtime = vi.fn(() => null);
  const MemoSession = memo(session), ForwardedOwner = forwardRef<HTMLDivElement, PluginSessionOwnerProps>(runtime);
  await workbench.activate(catalog(loaded(context => {context.registerView({...base("sample"),
    sessions: [{kind: "sample.item", Session: MemoSession}], sessionOwner: {Runtime: ForwardedOwner}});})));
  expect(session).not.toHaveBeenCalled(); expect(runtime).not.toHaveBeenCalled();
  const view = workbench.views.getSnapshot()[0]!;
  expect(view.sessions?.[0]?.kind).toBe("sample.item");
  const div = document.createElement("div"), root = createRoot(div); roots.push(root); document.body.append(div);
  const Owned = view.sessionOwner!.Runtime, Bound = view.sessions![0]!.Session;
  await act(async () => root.render(<><Owned onReady={() => () => {}} isDisabled={() => false} subscribe={() => () => {}}/>
    <Bound binding={{kind: "sample.item", resourceId: "item"}} id="id" title="Title" archived={false} open
      onOpenChange={() => {}} headerControls={null} onRenamed={() => {}}/></>));
  expect(session).toHaveBeenCalledOnce(); expect(runtime).toHaveBeenCalledOnce();
});

it.each([
  {name: "unknown kind", kinds: [{kind: "different"}], entries: [{kind: "sample.item", Session}]},
  {name: "missing declaration", kinds: undefined, entries: [{kind: "sample.item", Session}]},
  {name: "malformed declaration", kinds: "invalid", entries: [{kind: "sample.item", Session}]},
  {name: "extra field", kinds: [{kind: "sample.item"}], entries: [{kind: "sample.item", Session, extra: true}]},
  {name: "non-component", kinds: [{kind: "sample.item"}], entries: [{kind: "sample.item", Session: "invalid"}]},
])("rejects $name before ready and unwinds registered views", async ({kinds, entries}) => {
  const {workbench} = setup(), cleanup = vi.fn();
  const selected = loaded(context => {context.registerView(base("initial")); context.onDispose(cleanup);
    context.registerView({...base("invalid"), sessions: entries} as unknown as PluginViewContribution);}, kinds);
  if (kinds === undefined && selected.manifest.formatVersion === 3) delete (selected.manifest.agent as {submissionKinds?: unknown}).submissionKinds;
  await expect(workbench.activate(catalog(selected))).rejects.toMatchObject({code: "plugin_activation_failed", cause: {code: "plugin_view_invalid"}});
  expect(workbench.getSnapshot()[0]?.state).toBe("failed"); expect(workbench.views.getSnapshot()).toEqual([]); expect(cleanup).toHaveBeenCalledOnce();
});

it("rejects duplicate kinds across a package's views and unwinds the first", async () => {
  const {workbench} = setup();
  const selected = loaded(context => {
    context.registerView({...base("one"), sessions: [{kind: "sample.item", Session}]});
    context.registerView({...base("two"), sessions: [{kind: "sample.item", Session}]});
  });
  await expect(workbench.activate(catalog(selected))).rejects.toMatchObject({code: "plugin_activation_failed", cause: {code: "plugin_view_invalid"}});
  expect(workbench.views.getSnapshot()).toEqual([]);
});

it("does not turn Preview claims or old-format packages into verified sessions", async () => {
  const {workbench} = setup();
  const preview = loaded(context => {context.registerView({...base("sample"), sourceRole: "editor", writing: {Runtime, Session},
    sessions: [{kind: "unverified", Session}], sessionOwner: {Runtime}});}, [], false);
  await workbench.activate(catalog(preview));
  const view = workbench.views.getSnapshot()[0]!;
  expect(view.writing?.Runtime).toBeTypeOf("function"); expect(view.sessions).toBeUndefined(); expect(view.sessionOwner).toBeUndefined();
  await workbench.deactivate("sample_plugin");
});


it("accepts distinct declared kinds on separate views and checks late registrations", async () => {
  const {workbench} = setup(); let register: ((view: PluginViewContribution) => unknown) | undefined;
  const selected = loaded(context => {register = context.registerView;
    context.registerView({...base("one"), sessions: [{kind: "sample.item", Session}]});
    context.registerView({...base("two"), sessions: [{kind: "sample.other", Session}]});
  }, [{kind: "sample.item"}, {kind: "sample.other"}]);
  await workbench.activate(catalog(selected));
  expect(workbench.views.getSnapshot().map(view => view.sessions?.[0]?.kind)).toEqual(["sample.item", "sample.other"]);
  expect(() => register?.({...base("duplicate"), sessions: [{kind: "sample.item", Session}]}))
    .toThrow("plugin_view_invalid");
  expect(workbench.views.getSnapshot()).toHaveLength(2);
});

it("keeps old-format package views on their legacy interface", async () => {
  const {workbench} = setup();
  const manifest = decodePluginManifest({formatVersion: 1, id: "old_plugin", version: "1.0.0", apiVersion: 1,
    entry: "entry.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME, dependencies: {required: [], optional: []},
    provides: [], consumes: {required: [], optional: []}});
  if (!hasPluginFrontend(manifest)) throw new Error("frontend missing");
  const selected: LoadedRuntimePlugin = {manifest, packageKey: key, entryUrl: "/fixture/old.js", styles: [], module: {
    activate(context) {context.registerView({...base("old"), sourceRole: "editor", writing: {Runtime, Session},
      sessions: [{kind: "undeclared", Session}], sessionOwner: {Runtime}});},
  }};
  await workbench.activate(catalog(selected));
  const view = workbench.views.getSnapshot()[0]!;
  expect(view.writing?.Runtime).toBeTypeOf("function"); expect(view.sessions).toBeUndefined(); expect(view.sessionOwner).toBeUndefined();
});


it("keeps existing v3 packages without session contributions on the legacy path", async () => {
  const {workbench} = setup();
  const selected = loaded(context => {context.registerView({...base("legacy"), sourceRole: "editor", writing: {Runtime, Session}});}, "not-used");
  await workbench.activate(catalog(selected));
  expect(workbench.views.getSnapshot()[0]?.writing?.Runtime).toBeTypeOf("function");
  expect(workbench.views.getSnapshot()[0]?.sessions).toBeUndefined();
  expect(workbench.getSnapshot()[0]?.state).toBe("ready");
});
