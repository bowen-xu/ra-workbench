// @vitest-environment happy-dom
import {act, createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {decodePluginManifest, hasPluginFrontend, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginWritingRuntimeBinding, PluginWritingRuntimeProps, PluginWritingWorkspaceHostProps} from "@research-assistant/workbench-sdk/activation";
import {getReaderCloseCoordinator} from "../../../core/workspace/DocumentCloseCoordinator";
import {useWritingConversationSession} from "../../../core/features/agent/context/AgentConversationAdapters";
import {WorkbenchApp} from "../../WorkbenchApp";
import {assembleWorkbench, type WorkbenchComposition} from "../../workbenchComposition";
import {createRuntimePluginWorkbench} from "./runtimePluginWorkbench";

const probes = vi.hoisted(() => ({coreMounts: 0, coreUnmounts: 0}));
vi.mock("../../../core/runtime/appStorage", () => ({getAppStorage: () => localStorage}));
vi.mock("../../../core/runtime/appRuntime", async original => ({
  ...await original<typeof import("../../../core/runtime/appRuntime")>(), getAppRuntime: () => ({storage: localStorage}),
}));
vi.mock("../../../core/runtime/platformCore", async original => ({
  ...await original<typeof import("../../../core/runtime/platformCore")>(), isDesktopRuntime: () => false,
}));
vi.mock("../../../core/runtime/desktopZoom", () => ({installDesktopZoom: () => () => undefined}));
vi.mock("../../desktopLifecycle", () => ({installDesktopLifecycle: async () => () => undefined}));
vi.mock("../../../core/components/text-editor/useTextDocuments", () => ({useTextDocuments: () => ({
  activeId: undefined, surface: null, deactivate() {}, forgetOwner() {}, restoreOwner() {},
})}));
vi.mock("../../../core/features/notes/workspace/useNoteDocumentTabHost", () => ({useNoteDocumentTabHost: () => undefined}));
vi.mock("../../../core/public/noteWorkspace", () => ({CoreNoteWorkspace: () => null,
  CoreNoteWorkspaceHost: ({children}: {children: ReactNode}) => children}));
vi.mock("../../../core/features/agent/AgentCanvasShell", () => ({AgentCanvasShell: ({children}: {children: ReactNode}) => <CanvasProbe>{children}</CanvasProbe>}));
vi.mock("../../notes/ReadingNoteFloatingPanel", () => ({ReadingNoteFloatingPanel: () => null}));
vi.mock("../../../core/public/workbench", async original => {
  const actual = await original<typeof import("../../../core/public/workbench")>();
  return {...actual, AppWindowToolbar: ({onTabHostChange}: {onTabHostChange: (host: HTMLDivElement | null) => void}) => {
    useLayoutEffect(() => {const host = document.createElement("div"); onTabHostChange(host); return () => onTabHostChange(null);}, [onTabHostChange]);
    return null;
  }};
});
vi.mock("../../../core/features/settings/SettingsWorkspace", () => ({SettingsWorkspace: () => <span>Core settings</span>}));
vi.mock("../../../core/components/AppToaster", () => ({AppToaster: () => null}));
vi.mock("../../../core/components/PreviewResetControl", () => ({PreviewResetControl: () => null}));
vi.mock("../../../core/components/NotesPreviewControl", () => ({NotesPreviewControl: () => null}));
vi.mock("../../../core/components/NoteRecoveryPreviewControl", () => ({NoteRecoveryPreviewControl: () => null}));

const CanvasContext = createContext("outside"), FileContext = createContext<object | null>(null);
function CanvasProbe({children}: {children: ReactNode}) {
  useEffect(() => {probes.coreMounts++; return () => {probes.coreUnmounts++;};}, []);
  const Session = useWritingConversationSession();
  return <CanvasContext value="original-canvas">{children}{Session && <Session id="conversation"
    directory={{manuscriptId: "paper", title: "Paper", path: "paper"}} title="Conversation" archived={false}
    open onOpenChange={() => undefined} headerControls={null} onRenamed={() => undefined}/>}</CanvasContext>;
}
const roots: Root[] = [], unregister: (() => void)[] = [];
beforeEach(() => {vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); probes.coreMounts = 0; probes.coreUnmounts = 0;});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  unregister.splice(0).forEach(dispose => dispose()); document.body.replaceChildren(); vi.clearAllMocks(); vi.unstubAllGlobals();
});
async function setup({ready = true, failRuntime = false, composition = assembleWorkbench([]), viewId = "writing", secondEditor = false, explicitOwners = false, failDuringActivation = false, genericOwner = false, genericExoticScope = false, genericStateless = false, genericSecondView = false}: {
  readonly ready?: boolean; readonly failRuntime?: boolean; readonly composition?: WorkbenchComposition;
  readonly viewId?: string; readonly secondEditor?: boolean; readonly explicitOwners?: boolean; readonly failDuringActivation?: boolean; readonly genericOwner?: boolean; readonly genericExoticScope?: boolean; readonly genericStateless?: boolean; readonly genericSecondView?: boolean;
} = {}) {
  const workbench = createRuntimePluginWorkbench({storage: localStorage});
  let runtimeFails = failRuntime;
  const seen = {owners: [] as object[], workspaces: [] as object[], sessions: [] as object[], canvas: [] as string[],
    props: [] as PluginWritingWorkspaceHostProps[], runtime: [] as PluginWritingRuntimeProps[],
    bindings: [] as PluginWritingRuntimeBinding[], releases: [] as (() => void)[], abandoned: [] as PluginWritingRuntimeProps[], unmounted: 0,
    secondaryMounts: 0, secondaryUnmounts: 0, secondarySessions: [] as object[], secondaryOwners: [] as object[], secondaryRuntime: [] as PluginWritingRuntimeProps[],
    genericOwners: [] as object[], genericViews: [] as (object | null)[], genericSessions: [] as (object | null)[], genericRuntime: [] as PluginWritingRuntimeProps[],
    genericBindings: [] as PluginWritingRuntimeBinding[], genericUnmounts: 0,
    genericViewOwners: [] as {id: string; owner: object | null}[], genericSessionOwners: [] as {kind: string; owner: object | null}[]};
  const prepareClose = vi.fn(async () => true);
  const secondaryPrepareClose = vi.fn(async () => true);
  const genericPrepareClose = vi.fn(async () => true);
  function Runtime(props: PluginWritingRuntimeProps) {
    if (runtimeFails) {
      seen.abandoned.push(props);
      throw Object.assign(new Error("Synthetic initial owner failure"), {code: "WRITING_OWNER_UNAVAILABLE"});
    }
    const [owner] = useState(() => ({}));
    const binding = useMemo<PluginWritingRuntimeBinding>(() => ({Scope: ({children}) => <FileContext value={owner}>{children}</FileContext>, prepareClose}), [owner]);
    useEffect(() => {seen.owners.push(owner); return () => {seen.unmounted++;};}, [owner]);
    useEffect(() => {
      seen.runtime.push(props); seen.bindings.push(binding);
      if (!ready) return;
      const release = props.onReady(binding); seen.releases.push(release); return release;
    }, [props.onReady, binding]);
    return null;
  }
  function Session() {
    const owner = useContext(FileContext); if (!owner) throw new Error("Missing original file owner");
    seen.sessions.push(owner); seen.canvas.push(useContext(CanvasContext)); return <span>Bound writing session</span>;
  }
  function SecondaryRuntime(props: PluginWritingRuntimeProps) {
    const [owner] = useState(() => ({}));
    const binding = useMemo<PluginWritingRuntimeBinding>(() => ({Scope: ({children}) => <FileContext value={owner}>{children}</FileContext>, prepareClose: secondaryPrepareClose}), [owner]);
    useEffect(() => {seen.secondaryMounts++; seen.secondaryOwners.push(owner); seen.secondaryRuntime.push(props); return () => {seen.secondaryUnmounts++;};}, []);
    useEffect(() => props.onReady(binding), [props.onReady, binding]);
    return null;
  }
  function SecondarySession() {
    const owner = useContext(FileContext); if (!owner) throw new Error("Missing secondary owner");
    seen.secondarySessions.push(owner); return <span>Secondary session</span>;
  }
  const manifest = decodePluginManifest({formatVersion: explicitOwners ? 3 : 1, id: "project_fixture", version: "1.0.0", apiVersion: 1,
    ...(explicitOwners ? {agent: {submissionKinds: [{kind: "fixture.first"}]}} : {}),
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [{id: "project.sources", version: 1}], consumes: {required: [], optional: []}});
  const module = {activate(context: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
    context.registerView({id: viewId, title: "Writing", sourceRole: "editor", writing: {Runtime, Session},
      ...(explicitOwners ? {sessionOwner: {Runtime}, sessions: [{kind: "fixture.first", Session: () => <Session/>}]} : {}), render(props) {
      const owner = useContext(FileContext); if (!owner) throw new Error("Workspace fallback must not create another owner");
      seen.workspaces.push(owner); seen.props.push(props.writingWorkspace!); return <textarea defaultValue="Retained writing draft"/>;
    }});
    if (failDuringActivation) context.registerView({id: "duplicate", title: "Duplicate", render: () => null,
      sessions: [{kind: "fixture.first", Session: () => null}]});
  }};
  const secondaryManifest = decodePluginManifest({formatVersion: explicitOwners ? 3 : 1, id: "other_fixture", version: "1.0.0", apiVersion: 1,
    ...(explicitOwners ? {agent: {submissionKinds: [{kind: "fixture.second"}]}} : {}),
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [{id: "project.sources", version: 1}], consumes: {required: [], optional: []}});
  const secondaryModule = {activate(context: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
    context.registerView({id: "writing", title: "Second editor", sourceRole: "editor",
      writing: {Runtime: SecondaryRuntime, Session: SecondarySession},
      ...(explicitOwners ? {sessionOwner: {Runtime: SecondaryRuntime}, sessions: [{kind: "fixture.second", Session: () => <SecondarySession/>}]} : {}),
      render: () => explicitOwners ? <SecondarySession/> : null});
  }};
  function GenericRuntime(props: PluginWritingRuntimeProps) {
    const [owner] = useState(() => ({}));
    const binding = useMemo<PluginWritingRuntimeBinding>(() => {
      const Scope = ({children}: {children: ReactNode}) => <FileContext value={owner}>{children}</FileContext>;
      return {Scope: genericExoticScope ? memo(Scope) : Scope, prepareClose: genericPrepareClose};
    }, [owner]);
    useEffect(() => {seen.genericOwners.push(owner); seen.genericRuntime.push(props); seen.genericBindings.push(binding); return () => {seen.genericUnmounts++;};}, []);
    useEffect(() => props.onReady(binding), [props.onReady, binding]); return null;
  }
  function GenericSession({binding}: import("@research-assistant/workbench-sdk/activation").PluginBoundSessionProps) {
    const owner = useContext(FileContext); if (!owner && !genericStateless) throw new Error("Missing generic session scope");
    seen.genericSessions.push(owner); seen.genericSessionOwners.push({kind: binding.kind, owner}); return <span>Generic session scope</span>;
  }
  function GenericView({id = "generic"}: {id?: string}) {
    const owner = useContext(FileContext); if (!owner && !genericStateless) throw new Error("Missing generic view scope");
    seen.genericViews.push(owner); seen.genericViewOwners.push({id, owner});
    const Bound = workbench.views.getSnapshot().find(view => view.id === id)!.sessions![0]!.Session;
    return <Bound binding={{kind: id === "generic" ? "fixture.generic" : "fixture.generic2", resourceId: "resource"}} id="conversation" title="Title" archived={false}
      open onOpenChange={() => {}} headerControls={null} onRenamed={() => {}}/>;
  }
  const genericManifest = decodePluginManifest({formatVersion: 3, id: "generic_fixture", version: "1.0.0", apiVersion: 1,
    agent: {submissionKinds: [{kind: "fixture.generic"}, ...(genericSecondView ? [{kind: "fixture.generic2"}] : [])]}, entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []}});
  const genericModule = {activate(context: import("@research-assistant/workbench-sdk/activation").PluginActivationContext) {
    context.registerView({id: "generic", title: "Generic", ...(genericStateless ? {} : {sessionOwner: {Runtime: GenericRuntime}}),
      sessions: [{kind: "fixture.generic", Session: GenericSession}], render: () => <GenericView/>});
    if (genericSecondView) context.registerView({id: "generic2", title: "Generic two", sessionOwner: {Runtime: GenericRuntime},
      sessions: [{kind: "fixture.generic2", Session: GenericSession}], render: () => <GenericView id="generic2"/>});
  }};
  if (!hasPluginFrontend(manifest) || !hasPluginFrontend(secondaryManifest) || !hasPluginFrontend(genericManifest))
    throw new Error("frontend missing");
  const catalog = {plugins: [{manifest, module, entryUrl: "/synthetic/entry.js", styles: [], ...(explicitOwners ? {packageKey: "a".repeat(64)} : {})},
    ...(secondEditor ? [{manifest: secondaryManifest, module: secondaryModule, entryUrl: "/synthetic/other.js", styles: [], ...(explicitOwners ? {packageKey: "b".repeat(64)} : {})}] : []),
    ...(genericOwner ? [{manifest: genericManifest, module: genericModule, entryUrl: "/synthetic/generic.js", styles: [], packageKey: "c".repeat(64)}] : [])],
    bindings: [], unavailableOptional: []};
  const node = document.createElement("div"); document.body.append(node);
  const root = createRoot(node, {onCaughtError: vi.fn()}); roots.push(root);
  await act(async () => root.render(<WorkbenchApp composition={composition} runtimePlugins={workbench} initialLocation={{view: "settings"}}/>));
  const activate = () => act(async () => {await workbench.activate(catalog);});
  return {workbench, node, seen, prepareClose, secondaryPrepareClose, genericPrepareClose, activate, setRuntimeFailure: (value: boolean) => {runtimeFails = value;}};
}

it("mounts an editor role under an unfamiliar view ID and keeps its owner through refused close", async () => {
  const f = await setup({viewId: "external_editor"}); await f.activate();
  expect(f.seen.owners).toHaveLength(1);
  expect(f.seen.workspaces.length).toBeGreaterThan(0);
  expect(f.seen.sessions.length).toBeGreaterThan(0);
  expect([...f.seen.workspaces, ...f.seen.sessions].every(owner => owner === f.seen.owners[0])).toBe(true);
  const draft = f.node.querySelector("textarea")!;
  f.prepareClose.mockResolvedValueOnce(false);
  await act(async () => {await expect(f.workbench.deactivate("project_fixture")).rejects.toMatchObject({code: "plugin_deactivation_failed"});});
  expect(f.node.querySelector("textarea")).toBe(draft);
  expect(f.seen.unmounted).toBe(0);
  await act(async () => {await f.workbench.deactivate("project_fixture");});
  expect(f.prepareClose).toHaveBeenCalledTimes(2);
  expect(f.seen.unmounted).toBe(1);
  expect(f.node.querySelector("textarea")).toBeNull();
  expect(probes.coreMounts).toBe(1); expect(probes.coreUnmounts).toBe(0);
});

it("binds the first registered editor role and can safely remove its unmounted peer", async () => {
  const f = await setup({viewId: "external_editor", secondEditor: true}); await f.activate();
  expect(f.seen.owners).toHaveLength(1);
  expect(f.seen.secondaryMounts).toBe(0);
  expect(f.seen.sessions.at(-1)).toBe(f.seen.owners[0]);
  await act(async () => {await f.workbench.deactivate("other_fixture");});
  expect(f.secondaryPrepareClose).not.toHaveBeenCalled();
  expect(f.seen.secondaryMounts).toBe(0);
  expect(f.seen.owners).toHaveLength(1);
  await act(async () => {await f.workbench.deactivate("project_fixture");});
  expect(f.prepareClose).toHaveBeenCalledOnce();
  expect(f.seen.unmounted).toBe(1);
  expect(f.workbench.views.getSnapshot()).toEqual([]);
});

it("selects the next editor only after the original owner has safely closed", async () => {
  const f = await setup({viewId: "external_editor", secondEditor: true}); await f.activate();
  f.prepareClose.mockResolvedValueOnce(false);
  await act(async () => {await expect(f.workbench.deactivate("project_fixture")).rejects.toMatchObject({code: "plugin_deactivation_failed"});});
  expect(f.seen.secondaryMounts).toBe(0); expect(f.seen.unmounted).toBe(0);
  await act(async () => {await f.workbench.deactivate("project_fixture");});
  expect(f.seen.unmounted).toBe(1); expect(f.seen.secondaryMounts).toBe(1);
  expect(f.seen.secondarySessions.length).toBeGreaterThan(0);
  await act(async () => {await f.workbench.deactivate("other_fixture");});
  expect(f.secondaryPrepareClose).toHaveBeenCalledOnce();
  expect(f.seen.secondaryUnmounts).toBe(1);
});

it("mounts one Runtime after Core and shares its Scope at the original workspace and session positions", async () => {
  const f = await setup();
  expect(probes.coreMounts).toBe(1);
  await f.activate();
  expect(f.seen.owners).toHaveLength(1);
  expect(f.seen.workspaces.length).toBeGreaterThan(0);
  expect(f.seen.sessions.length).toBeGreaterThan(0);
  expect([...f.seen.workspaces, ...f.seen.sessions].every(owner => owner === f.seen.owners[0])).toBe(true);
  expect(f.seen.canvas.every(value => value === "original-canvas")).toBe(true);
  expect(probes.coreMounts).toBe(1); expect(probes.coreUnmounts).toBe(0);
  expect(f.seen.props[0]?.tabHost).toBeInstanceOf(HTMLDivElement);
  expect(f.seen.props[0]?.tabsActive).toBe(false);
  expect(f.seen.props[0]?.onOperationBusyChange).toBeTypeOf("function");
  expect(f.seen.props[0]?.onFocusModeChange).toBeTypeOf("function");
});

it("keeps hidden writing Runtime and its draft after refused close and removes it only after preparation commits", async () => {
  const f = await setup(); await f.activate();
  const draft = f.node.querySelector("textarea")!, original = f.workbench.views.getSnapshot()[0];
  const corePrepare = vi.fn(async () => true);
  unregister.push(getReaderCloseCoordinator().register("retained-core-note", {isActive: () => false, prepare: corePrepare, commit() {}}));
  f.prepareClose.mockResolvedValueOnce(false);
  await act(async () => {await expect(f.workbench.deactivate("project_fixture")).rejects.toMatchObject({code: "plugin_deactivation_failed"});});
  expect(f.seen.unmounted).toBe(0); expect(f.node.querySelector("textarea")).toBe(draft);
  expect(f.workbench.views.getSnapshot()[0]).toBe(original);
  expect(corePrepare).not.toHaveBeenCalled();
  expect(f.seen.runtime[0]!.isDisabled()).toBe(true);
  await act(async () => {await f.workbench.deactivate("project_fixture");});
  expect(corePrepare).toHaveBeenCalledOnce();
  expect(f.seen.unmounted).toBe(1); expect(f.node.querySelector("textarea")).toBeNull();
  expect(probes.coreMounts).toBe(1); expect(probes.coreUnmounts).toBe(0);
});

it("blocks an unready Runtime and accepts only that retained registration's late binding", async () => {
  const f = await setup({ready: false}); await f.activate();
  expect(f.seen.workspaces).toEqual([]); expect(f.seen.sessions).toEqual([]);
  await act(async () => {await expect(f.workbench.deactivate("project_fixture")).rejects.toMatchObject({code: "plugin_deactivation_failed"});});
  expect(f.prepareClose).not.toHaveBeenCalled(); expect(f.seen.unmounted).toBe(0);
  const oldRuntime = f.seen.runtime[0]!, oldBinding = f.seen.bindings[0]!;
  let oldRelease: () => void = () => undefined;
  await act(async () => {oldRelease = oldRuntime.onReady(oldBinding);});
  expect(f.seen.sessions.length).toBeGreaterThan(0);
  expect(oldRuntime.isDisabled()).toBe(true);
  await act(async () => {await f.workbench.deactivate("project_fixture");});
  await f.activate();
  const newRuntime = f.seen.runtime.at(-1)!, newBinding = f.seen.bindings.at(-1)!;
  await act(async () => {newRuntime.onReady(newBinding);});
  const current = f.workbench.views.getSnapshot()[0];
  await act(async () => {oldRelease(); oldRuntime.onReady(oldBinding);});
  expect(f.workbench.views.getSnapshot()[0]).toBe(current);
  expect(f.seen.sessions.at(-1)).toBe(f.seen.owners.at(-1));
  expect(f.seen.owners).toHaveLength(2); expect(probes.coreMounts).toBe(1);
});

it("keeps Core mounted when the writing Runtime fails its initial mount", async () => {
  const f = await setup({failRuntime: true}); await f.activate();
  expect(f.node.textContent).toContain("WRITING_OWNER_UNAVAILABLE");
  expect(f.node.textContent).toContain("Core settings");
  expect(f.seen.workspaces).toEqual([]); expect(f.seen.sessions).toEqual([]);
  expect(probes.coreMounts).toBe(1); expect(probes.coreUnmounts).toBe(0);
});

it("rejects extra, hidden and symbol binding fields while retaining the unready owner", async () => {
  const f = await setup({ready: false}); await f.activate();
  const binding = f.seen.bindings[0]!, runtime = f.seen.runtime[0]!;
  const invalid = [{...binding, Store: {synthetic: true}}, Object.defineProperty({...binding}, "extra", {value: true}),
    {...binding, [Symbol("extra")]: true}];
  for (const value of invalid) expect(() => runtime.onReady(value)).toThrow("plugin_writing_binding_invalid");
  expect(f.seen.workspaces).toEqual([]); expect(f.seen.sessions).toEqual([]);
  expect(f.prepareClose).not.toHaveBeenCalled(); expect(f.seen.unmounted).toBe(0);
  await act(async () => {runtime.onReady(binding);});
  expect(f.seen.sessions.at(-1)).toBe(f.seen.owners[0]);
});

it("rejects a failed initial mount's late publication after retrying the same registration", async () => {
  const f = await setup({failRuntime: true}); await f.activate();
  const abandoned = f.seen.abandoned[0]!;
  f.setRuntimeFailure(false);
  await act(async () => f.node.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(f.seen.owners).toHaveLength(1);
  const owner = f.seen.owners[0], stale = {};
  await act(async () => {abandoned.onReady({Scope: ({children}) => <FileContext value={stale}>{children}</FileContext>, prepareClose: async () => true});});
  expect(f.seen.workspaces.at(-1)).toBe(owner);
  expect(f.seen.sessions.at(-1)).toBe(owner);
  expect(f.node.querySelector("textarea")).not.toBeNull();
  expect(probes.coreMounts).toBe(1); expect(probes.coreUnmounts).toBe(0);
});


it("retains two explicit view owners independently through refusal and close", async () => {
  const f = await setup({viewId: "external_editor", secondEditor: true, explicitOwners: true}); await f.activate();
  expect(f.seen.owners).toHaveLength(1); expect(f.seen.secondaryMounts).toBe(1);
  expect(f.seen.sessions.at(-1)).toBe(f.seen.owners[0]);
  expect(f.seen.secondarySessions.at(-1)).toBe(f.seen.secondaryOwners[0]);
  expect(f.seen.secondaryOwners[0]).not.toBe(f.seen.owners[0]);
  const draft = f.node.querySelector("textarea")!;
  f.secondaryPrepareClose.mockResolvedValueOnce(false);
  await act(async () => {await expect(f.workbench.deactivate("other_fixture")).rejects.toMatchObject({code: "plugin_deactivation_failed"});});
  expect(f.seen.secondaryUnmounts).toBe(0); expect(f.seen.unmounted).toBe(0);
  expect(f.seen.secondaryRuntime[0]!.isDisabled()).toBe(true);
  expect(f.node.querySelector("textarea")).toBe(draft);
  expect(f.prepareClose).not.toHaveBeenCalled();
  await act(async () => {await f.workbench.deactivate("other_fixture");});
  expect(f.seen.secondaryUnmounts).toBe(1); expect(f.seen.unmounted).toBe(0);
  expect(f.node.querySelector("textarea")).toBe(draft);
  await act(async () => {await f.workbench.deactivate("project_fixture");});
  expect(f.prepareClose).toHaveBeenCalledOnce(); expect(f.seen.unmounted).toBe(1);
});


it("rolls back an unmounted explicit owner when activation fails", async () => {
  const f = await setup({explicitOwners: true, failDuringActivation: true});
  await expect(f.activate()).rejects.toMatchObject({code: "plugin_activation_failed", cause: {code: "plugin_view_invalid"}});
  expect(f.workbench.views.getSnapshot()).toEqual([]);
  expect(f.seen.owners).toEqual([]); expect(f.prepareClose).not.toHaveBeenCalled();
  expect(f.workbench.getSnapshot()[0]?.state).toBe("failed");
});


it("shares a non-editor owner scope with its view and explicit session until close settles", async () => {
  const f = await setup({explicitOwners: true, genericOwner: true}); await f.activate();
  expect(f.seen.genericOwners).toHaveLength(1);
  expect(f.seen.genericViews.at(-1)).toBe(f.seen.genericOwners[0]);
  expect(f.seen.genericSessions.at(-1)).toBe(f.seen.genericOwners[0]);
  let finish!: (value: boolean) => void;
  f.genericPrepareClose.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
  let stopping!: Promise<void>;
  await act(async () => {stopping = f.workbench.deactivate("generic_fixture"); await Promise.resolve();});
  await vi.waitFor(() => expect(f.workbench.getSnapshot().find(value => value.pluginId === "generic_fixture")?.state).toBe("deactivating"));
  expect(f.seen.genericRuntime[0]!.isDisabled()).toBe(true);
  expect(f.seen.genericUnmounts).toBe(0); expect(f.node.textContent).toContain("Generic session scope");
  await act(async () => {finish(true); await stopping;});
  expect(f.seen.genericUnmounts).toBe(1); expect(f.node.textContent).not.toContain("Generic session scope");
  expect(f.seen.unmounted).toBe(0); expect(f.prepareClose).not.toHaveBeenCalled();
});


it("rejects an old generic owner's late binding after the same view is reactivated", async () => {
  const f = await setup({explicitOwners: true, genericOwner: true}); await f.activate();
  const staleRuntime = f.seen.genericRuntime[0]!, staleBinding = f.seen.genericBindings[0]!;
  await act(async () => {await f.workbench.deactivate("generic_fixture");});
  await f.activate();
  expect(f.seen.genericOwners).toHaveLength(2);
  const active = f.seen.genericOwners[1], registration = f.workbench.views.getSnapshot().find(view => view.id === "generic");
  await act(async () => {staleRuntime.onReady(staleBinding);});
  expect(f.workbench.views.getSnapshot().find(view => view.id === "generic")).toBe(registration);
  expect(f.seen.genericViews.at(-1)).toBe(active); expect(f.seen.genericSessions.at(-1)).toBe(active);
});


it("accepts a React memo Scope from an explicit generic owner", async () => {
  const f = await setup({explicitOwners: true, genericOwner: true, genericExoticScope: true}); await f.activate();
  expect(f.seen.genericViews.at(-1)).toBe(f.seen.genericOwners[0]);
  expect(f.seen.genericSessions.at(-1)).toBe(f.seen.genericOwners[0]);
  await act(async () => {await f.workbench.deactivate("generic_fixture");});
  expect(f.seen.genericUnmounts).toBe(1);
});


it("leaves a self-contained session without an owner unscoped", async () => {
  const f = await setup({explicitOwners: true, genericOwner: true, genericStateless: true}); await f.activate();
  expect(f.seen.genericOwners).toEqual([]);
  expect(f.seen.genericViews.at(-1)).toBeNull(); expect(f.seen.genericSessions.at(-1)).toBeNull();
  await act(async () => {await f.workbench.deactivate("generic_fixture");});
  expect(f.genericPrepareClose).not.toHaveBeenCalled();
});


it("keeps two views of one package in distinct scopes and closes them atomically", async () => {
  const f = await setup({explicitOwners: true, genericOwner: true, genericSecondView: true}); await f.activate();
  expect(f.seen.genericOwners).toHaveLength(2); expect(f.seen.genericOwners[0]).not.toBe(f.seen.genericOwners[1]);
  expect(f.seen.genericViewOwners.filter(row => row.id === "generic").at(-1)?.owner).toBe(f.seen.genericOwners[0]);
  expect(f.seen.genericViewOwners.filter(row => row.id === "generic2").at(-1)?.owner).toBe(f.seen.genericOwners[1]);
  expect(f.seen.genericSessionOwners.filter(row => row.kind === "fixture.generic").at(-1)?.owner).toBe(f.seen.genericOwners[0]);
  expect(f.seen.genericSessionOwners.filter(row => row.kind === "fixture.generic2").at(-1)?.owner).toBe(f.seen.genericOwners[1]);
  f.genericPrepareClose.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await act(async () => {await expect(f.workbench.deactivate("generic_fixture")).rejects.toMatchObject({code: "plugin_deactivation_failed"});});
  expect(f.seen.genericUnmounts).toBe(0); expect(f.workbench.views.getSnapshot().filter(view => view.pluginId === "generic_fixture")).toHaveLength(2);
  await act(async () => {await f.workbench.deactivate("generic_fixture");});
  expect(f.seen.genericUnmounts).toBe(2); expect(f.seen.unmounted).toBe(0);
});
