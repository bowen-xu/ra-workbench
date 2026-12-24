// @vitest-environment happy-dom
import {readFileSync} from "node:fs";
import {act, forwardRef, useLayoutEffect, type ReactNode} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginWorkspaceHostProps, RuntimePluginModule} from "@research-assistant/workbench-sdk/activation";
import type {ReadingNoteSource} from "@research-assistant/core/notes";
import {getReaderCloseCoordinator} from "../../../core/workspace/DocumentCloseCoordinator";
import {useReadingNoteResearchActions} from "../../../core/features/notes/reading-notes/ReadingNotePresentation";
import {WorkbenchApp} from "../../WorkbenchApp";
import {assembleWorkbench} from "../../workbenchComposition";
import {createRuntimePluginWorkbench} from "./runtimePluginWorkbench";

const effects = vi.hoisted(() => ({floatingActions: undefined as unknown, noteOwnerRenders: 0,
  deactivate: vi.fn(), forgetOwner: vi.fn(), restoreOwner: vi.fn(() => undefined), settingsCapture: vi.fn(),
  settingsRenders: vi.fn(), noteWorkspaceRenders: vi.fn(), pluginHubRenders: vi.fn()}));
vi.mock("../../../core/runtime/appStorage", () => ({getAppStorage: () => localStorage}));
vi.mock("../../../core/runtime/appRuntime", async importOriginal => ({
  ...await importOriginal<typeof import("../../../core/runtime/appRuntime")>(), getAppRuntime: () => ({storage: localStorage}),
}));
vi.mock("../../../core/runtime/platformCore", async importOriginal => ({
  ...await importOriginal<typeof import("../../../core/runtime/platformCore")>(), isDesktopRuntime: () => false,
}));
vi.mock("../../../core/runtime/desktopZoom", () => ({installDesktopZoom: () => () => undefined}));
vi.mock("../../desktopLifecycle", () => ({installDesktopLifecycle: async () => () => undefined}));
vi.mock("../../../core/components/text-editor/useTextDocuments", () => ({useTextDocuments: () => ({
  activeId: undefined, surface: null, deactivate: effects.deactivate, forgetOwner: effects.forgetOwner, restoreOwner: effects.restoreOwner,
})}));
vi.mock("../../../core/features/notes/workspace/useNoteDocumentTabHost", () => ({useNoteDocumentTabHost: () => undefined}));
vi.mock("../../../core/public/noteWorkspace", async () => {
  const {memo: reactMemo} = await import("react");
  return {
    CoreNoteWorkspace: reactMemo(function MockCoreNoteWorkspace(props: {readonly active?: boolean}) {
      effects.noteWorkspaceRenders(props.active);
      return <div data-core-note-workspace={String(props.active)} />;
    }),
    CoreNoteWorkspaceHost: ({children}: {children: ReactNode}) => {effects.noteOwnerRenders++; return children;},
  };
});
vi.mock("../../../core/features/agent/AgentCanvasShell", () => ({AgentCanvasShell: ({children}: {children: ReactNode}) => children}));
vi.mock("../../notes/ReadingNoteFloatingPanel", () => ({ReadingNoteFloatingPanel: () => {
  effects.floatingActions = useReadingNoteResearchActions(); return null;
}}));
vi.mock("../../../core/public/workbench", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../core/public/workbench")>();
  return {...actual, AppWindowToolbar: ({onTabHostChange}: {onTabHostChange: (host: HTMLDivElement | null) => void}) => {
    useLayoutEffect(() => {const host = document.createElement("div"); onTabHostChange(host); return () => onTabHostChange(null);}, [onTabHostChange]);
    return null;
  }};
});
vi.mock("../../../core/features/settings/SettingsWorkspace", async () => {
  const {memo: reactMemo} = await import("react");
  return {
    SettingsWorkspace: reactMemo(function MockSettingsWorkspace(props: {
      readonly browserCaptureAvailable: boolean;
      readonly active?: boolean;
    }) {
      effects.settingsCapture(props.browserCaptureAvailable);
      effects.settingsRenders(props.active);
      return <div data-settings-workspace={String(props.active)} />;
    }),
  };
});
vi.mock("../../../core/features/settings/PluginHubWorkspace", async () => {
  const {memo: reactMemo} = await import("react");
  return {
    PluginHubWorkspace: reactMemo(function MockPluginHubWorkspace(props: {
      readonly active?: boolean;
      readonly onOpenPluginSettings?: (pluginId: string) => void;
    }) {
      effects.pluginHubRenders(props.active, props.onOpenPluginSettings);
      return <div data-plugin-hub={String(props.active)} />;
    }),
  };
});
vi.mock("../../../core/components/AppToaster", () => ({AppToaster: () => null}));
vi.mock("../../../core/components/PreviewResetControl", () => ({PreviewResetControl: () => null}));
vi.mock("../../../core/components/NotesPreviewControl", () => ({NotesPreviewControl: () => null}));
vi.mock("../../../core/components/NoteRecoveryPreviewControl", () => ({NoteRecoveryPreviewControl: () => null}));

const roots: Root[] = [], unregister: (() => void)[] = [];
beforeEach(() => {vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); effects.floatingActions = undefined; effects.noteOwnerRenders = 0;});
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  unregister.splice(0).forEach(dispose => dispose()); document.body.replaceChildren(); vi.clearAllMocks(); vi.unstubAllGlobals();
});

// As icon libraries make them, an object rather than a function.
const LibraryIcon = forwardRef<SVGSVGElement, {readonly size: number; readonly strokeWidth: number}>(({size}, ref) => <svg ref={ref} data-library-icon={size}/>);
async function setup(priority?: number, readerView = "library") {
  const workbench = createRuntimePluginWorkbench({storage: localStorage});
  const manifest = decodePluginManifest({formatVersion: 1, id: "source_fixture", version: "1.0.0", apiVersion: 1,
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [{id: "source.catalog", version: 1}], consumes: {required: [], optional: []}});
  let host: PluginWorkspaceHostProps | undefined;
  const ObjectActions = () => null;
  const readActiveTabId = vi.fn(() => "pdf:restored");
  const activate: RuntimePluginModule["activate"] = context => {
    context.registerView({id: readerView, title: "Catalog", icon: LibraryIcon, sourceRole: "reader", ...(priority === undefined ? {} : {priority}), restore: {homeTabId: "library", readActiveTabId},
      sourceActions: {ObjectActions}, render: props => {host = props.workspace; return null;}});
  };
  const node = document.createElement("div"); document.body.append(node);
  const root = createRoot(node); roots.push(root);
  await act(async () => root.render(<WorkbenchApp composition={assembleWorkbench([])} runtimePlugins={workbench}/>));
  const start = () => workbench.activate({plugins: [{manifest, module: {activate}, entryUrl: "/fixture/index.js", styles: []}], bindings: [], unavailableOptional: []});
  await act(start);
  const read = () => {if (!host) throw new Error("Actual WorkbenchApp did not supply its workspace host"); return host;};
  let mount = 0;
  const remount = () => act(async () => root.render(<WorkbenchApp key={++mount} composition={assembleWorkbench([])} runtimePlugins={workbench}/>));
  return {workbench, node, read, start, remount, readActiveTabId};
}
const source: ReadingNoteSource = {sourceId: "synthetic-source", sourceTitle: "Synthetic source", attachmentId: "attachment",
  contentSha256: "a".repeat(64), pageIndex: 0, rects: [], quoteExact: "", quotePrefix: "", quoteSuffix: "", state: "page_only"};
const inspect = (detail: {source: ReadingNoteSource; resolve: () => void; reject: (reason: Error) => void}) =>
  window.dispatchEvent(new CustomEvent("research-assistant:inspect-reading-source", {detail}));

it("routes source inspection and retained tabs through the actual reader view, including restart and withdrawal", async () => {
  const {workbench, read, node, remount, start} = await setup(undefined, "foreign_reader");
  expect(read().navigationTabId).toBe("pdf:restored");
  await act(async () => read().onNavigateTab("pdf:next"));
  expect(read().navigationTabId).toBe("pdf:next");
  await act(async () => read().onSessionsChanged(["pdf:next"], "pdf:next"));
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
  const request = {source, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(request));
  expect(read().openSource).toBe(source);
  expect(read().navigationTabId).toBe("pdf:next");
  await act(async () => read().onSourceOpened(true));
  expect(request.resolve).toHaveBeenCalledOnce(); expect(request.reject).not.toHaveBeenCalled();
  await remount();
  expect(read().navigationTabId).toBe("pdf:next");
  const pending = {source, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(pending));
  const oldAck = read().onSourceOpened;
  await act(async () => workbench.deactivate("source_fixture"));
  expect(pending.reject).toHaveBeenCalledOnce();
  await act(async () => oldAck(true));
  expect(pending.resolve).not.toHaveBeenCalled();
  await act(start);
  expect(read().openSource).toBeUndefined();
});

it("does not open an inspected source before a saved workspace permits navigation", async () => {
  const {workbench, read, node} = await setup(undefined, "foreign_reader"), coordinator = getReaderCloseCoordinator();
  await act(async () => {workbench.views.register("other_fixture", {id: "other_view", title: "Other", render: () => null});});
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Other"]')!.click());
  let finish!: (value: boolean) => void;
  unregister.push(coordinator.register("synthetic-unsaved", {isActive: () => true,
    prepare: () => new Promise(resolve => {finish = resolve;}), commit: vi.fn()}));
  const request = {source, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(request));
  expect(read().openSource).toBeUndefined();
  await act(async () => finish(false));
  expect(request.reject).toHaveBeenCalledOnce();
  expect(read().openSource).toBeUndefined();
});

it("shows Core capture status for the ready runtime library and follows its withdrawal and reactivation", async () => {
  const {workbench, node, start} = await setup();
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
  expect(effects.settingsCapture).toHaveBeenLastCalledWith(true);
  await act(async () => workbench.deactivate("source_fixture"));
  expect(effects.settingsCapture).toHaveBeenLastCalledWith(false);
  await act(start);
  expect(effects.settingsCapture).toHaveBeenLastCalledWith(true);
});

it("renders navigation by configured priority while registration order remains intact", async () => {
  const {workbench, node} = await setup(300);
  await act(async () => {
    workbench.views.register("project_fixture", {id: "writing", title: "写作", priority: 100, render: () => null});
    workbench.views.register("notes_fixture", {id: "notes", title: "笔记", priority: 200, render: () => null});
  });
  expect(workbench.views.getSnapshot().map(view => view.id)).toEqual(["library", "writing", "notes"]);
  expect([...node.querySelectorAll("button.nav-item")].map(button => button.getAttribute("aria-label")))
    .toEqual(["Catalog", "笔记", "写作", "插件中心", "设置"]);
});

it("draws the icon a plugin declares, a neutral one otherwise, and keeps settings at the end", async () => {
  const {workbench, node} = await setup(300);
  const Failing = () => {throw new Error("icon_failed");};
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await act(async () => {
    workbench.views.register("fixture", {id: "own", title: "Own", icon: ({size, strokeWidth}) => <svg data-own-icon={`${size}/${strokeWidth}`}/>, render: () => null});
    workbench.views.register("fixture", {id: "plain", title: "Plain", render: () => null});
    workbench.views.register("fixture", {id: "failing", title: "Failing", priority: -5000, icon: Failing, render: () => null});
  });
  error.mockRestore();
  const icon = (label: string) => node.querySelector(`button.nav-item[aria-label="${label}"] svg`);
  expect(icon("Own")?.getAttribute("data-own-icon")).toBe("22/1.6");
  expect(icon("Catalog")?.getAttribute("data-library-icon")).toBe("22");
  expect(icon("Plain")?.classList.contains("lucide-puzzle")).toBe(true);
  expect(icon("Failing")?.classList.contains("lucide-puzzle")).toBe(true);
  expect(icon("设置")?.classList.contains("lucide-settings")).toBe(true);
  expect([...node.querySelectorAll("button.nav-item")].at(-1)?.getAttribute("aria-label")).toBe("设置");
  expect([...node.querySelectorAll(".sidebar-footer button.nav-item")].map(item => item.getAttribute("aria-label"))).toEqual(["插件中心", "设置"]);
  expect(node.querySelector('[aria-controls="app-sidebar"]')).toBeNull();
});

it("keeps the dynamic note view in a vertical flex host and hides inactive registered views via RetainedSurface", async () => {
  const styles = document.createElement("style");
  styles.textContent = [
    readFileSync("apps/web/src/core/components/layout/RetainedSurface.css", "utf8"),
    readFileSync("apps/web/src/core/styles.css", "utf8"),
  ].join("\n");
  document.head.append(styles);
  try {
    const {workbench, node} = await setup();
    await act(async () => {
      workbench.views.register("notes_fixture", {id: "notes", title: "笔记",
        render: () => <span data-note-view="fixture"/>});
    });
    const content = node.querySelector('[data-note-view="fixture"]')!;
    const host = content.closest<HTMLDivElement>(".registered-workspace-host")!;
    const libraryHost = [...node.querySelectorAll<HTMLDivElement>(".registered-workspace-host")]
      .find(registered => registered !== host)!;
    const main = node.querySelector("main")!;
    expect(host.parentElement).toBe(main);
    expect(main.classList.contains("retained-surface-stage")).toBe(true);
    expect(host.hidden).toBe(true);
    expect(host.hasAttribute("inert")).toBe(true);
    expect(host.dataset.retainedActive).toBe("false");
    expect(getComputedStyle(host).visibility).toBe("hidden");
    expect(getComputedStyle(host).contentVisibility).toBe("hidden");
    expect(getComputedStyle(host).display).not.toBe("none");

    await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="笔记"]')!.click());
    expect(host.hidden).toBe(false);
    expect(host.hasAttribute("inert")).toBe(false);
    expect(host.dataset.retainedActive).toBe("true");
    expect(getComputedStyle(host).display).toBe("flex");
    expect(getComputedStyle(host).flexDirection).toBe("column");
    expect(getComputedStyle(host).minHeight).toBe("0");
    expect(getComputedStyle(host).visibility).not.toBe("hidden");
    expect(libraryHost.hidden).toBe(true);
    expect(libraryHost.hasAttribute("inert")).toBe(true);
    expect(libraryHost.dataset.retainedActive).toBe("false");
    expect(getComputedStyle(libraryHost).visibility).toBe("hidden");
    expect(getComputedStyle(libraryHost).contentVisibility).toBe("hidden");

    await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
    expect(host.hidden).toBe(true);
    expect(host.hasAttribute("inert")).toBe(true);
    expect(getComputedStyle(host).visibility).toBe("hidden");
    expect(getComputedStyle(host).contentVisibility).toBe("hidden");

    await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="笔记"]')!.click());
    expect(node.querySelector('[data-note-view="fixture"]')).toBe(content);
    expect(host.hidden).toBe(false);
    expect(host.hasAttribute("inert")).toBe(false);
    expect(getComputedStyle(host).display).toBe("flex");
  } finally {styles.remove();}
});

it("uses stable navigation IDs for equal default priorities independently of labels and re-registration", async () => {
  const {workbench, node} = await setup();
  let alpha!: ReturnType<typeof workbench.views.register>;
  await act(async () => {
    workbench.views.register("fixture", {id: "beta", title: "A label", render: () => null});
    alpha = workbench.views.register("fixture", {id: "alpha", title: "Z label", priority: 0, render: () => null});
  });
  const labels = () => [...node.querySelectorAll("button.nav-item")].map(button => button.getAttribute("aria-label"));
  expect(labels()).toEqual(["Z label", "A label", "Catalog", "插件中心", "设置"]);
  await act(async () => {await alpha.dispose();});
  await act(async () => {
    alpha = workbench.views.register("fixture", {id: "alpha", title: "Z label", render: () => null});
  });
  expect(labels()).toEqual(["Z label", "A label", "Catalog", "插件中心", "设置"]);
  expect(workbench.views.getSnapshot().map(view => view.id)).toEqual(["library", "beta", "alpha"]);
});

it("passes the actual App tab, source and item callbacks through the registered view and keeps Core note presentation", async () => {
  const {workbench, read} = await setup();
  expect(read().navigationTabId).toBe("pdf:restored"); expect(read().tabHost).toBeInstanceOf(HTMLDivElement);
  expect(read().project).toBeUndefined();
  expect(effects.floatingActions).toBe(workbench.views.getSnapshot()[0]?.sourceActions?.ObjectActions);
  expect(effects.noteOwnerRenders).toBeGreaterThan(0);
  await act(async () => read().onNavigateTab("pdf:next"));
  expect(read().navigationTabId).toBe("pdf:next");
  await act(async () => read().onSessionsChanged([], "library"));
  expect(read().navigationTabId).toBe("library");
  await act(async () => window.dispatchEvent(new CustomEvent("research-assistant:open-research-target", {
    detail: {kind: "source", id: "synthetic-source", labelSnapshot: "Synthetic source"},
  })));
  expect(read().openItemId).toBe("synthetic-source");
  await act(async () => read().onItemOpened()); expect(read().openItemId).toBeUndefined();
  const resolve = vi.fn(), reject = vi.fn();
  await act(async () => inspect({source, resolve, reject}));
  expect(read().openSource).toBe(source);
  await act(async () => read().onSourceOpened(true));
  expect(resolve).toHaveBeenCalledOnce(); expect(reject).not.toHaveBeenCalled(); expect(read().openSource).toBeUndefined();
});

it("awaits the original Core reader coordinator even for a hidden library and preserves its save owner after plugin withdrawal", async () => {
  const {workbench, node} = await setup(), coordinator = getReaderCloseCoordinator();
  const prepare = vi.fn(async () => true), commit = vi.fn();
  unregister.push(coordinator.register("synthetic-core-reading-note", {isActive: () => false, prepare, commit}));
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
  prepare.mockClear();
  let accept!: (saved: boolean) => void;
  prepare.mockImplementationOnce(() => new Promise(resolve => {accept = resolve;}));
  let closed!: Promise<void>;
  await act(async () => {closed = workbench.deactivate("source_fixture");});
  expect(prepare).toHaveBeenCalledOnce(); expect(workbench.views.getSnapshot()).toHaveLength(1);
  expect(effects.floatingActions).toBe(workbench.views.getSnapshot()[0]?.sourceActions?.ObjectActions);
  await act(async () => {accept(true); await closed;});
  expect(workbench.views.getSnapshot()).toEqual([]); expect(effects.floatingActions).toBeUndefined();
  expect(await coordinator.prepareAll()).toBe(true); expect(prepare).toHaveBeenCalledTimes(2);
  expect(commit).not.toHaveBeenCalled(); expect(effects.noteOwnerRenders).toBeGreaterThan(0);
});

it("does not let an older reader acknowledgment settle a later AI source inspection", async () => {
  const {read} = await setup(), first = {source, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(first));
  const oldAck = read().onSourceOpened;
  const second = {source: {...source, pageIndex: 1}, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(second));
  expect(first.reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message: "已由新的来源定位请求取代"}));
  await act(async () => oldAck(true));
  expect(second.resolve).not.toHaveBeenCalled(); expect(second.reject).not.toHaveBeenCalled();
  expect(read().openSource).toBe(second.source);
  await act(async () => read().onSourceOpened(true));
  expect(second.resolve).toHaveBeenCalledOnce(); expect(read().openSource).toBeUndefined();
});

it("rejects an outstanding AI source inspection when its actual owner stops", async () => {
  const {workbench, read, start} = await setup(), request = {source, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(request));
  const oldAck = read().onSourceOpened;
  await act(async () => workbench.deactivate("source_fixture"));
  expect(request.reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message: expect.stringContaining("plugin_unavailable")}));
  await act(async () => oldAck(true));
  expect(request.resolve).not.toHaveBeenCalled(); expect(request.reject).toHaveBeenCalledOnce();
  const unavailable = {source, resolve: vi.fn(), reject: vi.fn()};
  await act(async () => inspect(unavailable));
  expect(unavailable.reject).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({message: expect.stringContaining("plugin_unavailable")}));
  await act(start);
  expect(read().openSource).toBeUndefined();
});

it.each(["deactivating", "failed"] as const)("mounts a fresh Core workbench over the same %s retained library without invoking its closed restore context", async state => {
  const {workbench, node, remount, readActiveTabId} = await setup(), coordinator = getReaderCloseCoordinator();
  let finish!: (saved: boolean) => void;
  const pending = new Promise<boolean>(resolve => {finish = resolve;});
  unregister.push(coordinator.register("synthetic-retained-core-note", {isActive: () => false,
    prepare: () => pending, commit: vi.fn()}));
  const registered = workbench.views.getSnapshot()[0];
  const locationKey = "research-assistant:workspace.v1:location:composition:core";
  const saved = localStorage.getItem(locationKey);
  let stopping!: Promise<void>;
  await act(async () => {stopping = workbench.deactivate("source_fixture");});
  const rejected = expect(stopping).rejects.toMatchObject({code: "plugin_deactivation_failed"});
  if (state === "failed") await act(async () => {finish(false); await rejected;});
  expect(workbench.getSnapshot()[0]?.state).toBe(state);
  readActiveTabId.mockClear();
  try {
    await remount();
    expect(readActiveTabId).not.toHaveBeenCalled();
    expect(workbench.views.getSnapshot()[0]).toBe(registered);
    expect(node.querySelector('button[aria-label="设置"]')).not.toBeNull();
    expect(node.textContent).toContain(state === "failed" ? "此管理视图未能安全停用" : "正在停用管理视图");
    expect(effects.noteOwnerRenders).toBeGreaterThan(0);
    expect(localStorage.getItem(locationKey)).toBe(saved);
  } finally {
    if (state === "deactivating") await act(async () => {finish(false); await rejected;});
  }
});

it("wires role-based sourceActions alongside legacy reading fallback and rejects malformed declarations", async () => {
  const workbench = createRuntimePluginWorkbench({storage: localStorage});
  const manifest = decodePluginManifest({formatVersion: 1, id: "source_actions_fixture", version: "1.0.0", apiVersion: 1,
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [{id: "source.catalog", version: 1}], consumes: {required: [], optional: []}});
  const ObjectActions = () => null;
  const TemplateDialog = () => null;
  const openDetail = vi.fn();
  const node = document.createElement("div"); document.body.append(node);
  const root = createRoot(node); roots.push(root);
  await act(async () => root.render(<WorkbenchApp composition={assembleWorkbench([])} runtimePlugins={workbench}/>));

  const activateValid: RuntimePluginModule["activate"] = context => {
    context.registerView({
      id: "library", title: "Sources", sourceRole: "reader",
      sourceActions: {ObjectActions, TemplateDialog, openDetail},
      render: () => null,
    });
  };
  await act(() => workbench.activate({
    plugins: [{manifest, module: {activate: activateValid}, entryUrl: "/fixture/valid.js", styles: []}],
    bindings: [], unavailableOptional: [],
  }));
  const registered = workbench.views.getSnapshot()[0];
  expect(registered?.sourceActions?.ObjectActions).toBeTypeOf("function");
  expect(registered?.sourceActions?.TemplateDialog).toBeTypeOf("function");
  expect(effects.floatingActions).toBe(registered?.sourceActions?.ObjectActions);
  registered?.sourceActions?.openDetail?.("item-1");
  expect(openDetail).toHaveBeenCalledWith("item-1");
  await act(async () => workbench.deactivate("source_actions_fixture"));

  for (const [index, invalidView] of [
    {id: "bad-role", title: "Bad", sourceActions: {openDetail}, render: () => null},
    {id: "bad-key", title: "Bad", sourceRole: "reader" as const, sourceActions: {unknownKey: openDetail} as never, render: () => null},
  ].entries()) {
    const isolated = createRuntimePluginWorkbench({storage: localStorage});
    const invalidManifest = decodePluginManifest({formatVersion: 1, id: `invalid_source_actions_${index}`, version: "1.0.0", apiVersion: 1,
      entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
      dependencies: {required: [], optional: []}, provides: [{id: "source.catalog", version: 1}], consumes: {required: [], optional: []}});
    let caught: unknown;
    const activateInvalid: RuntimePluginModule["activate"] = context => {
      try {context.registerView(invalidView);} catch (error) {caught = error;}
    };
    await act(() => isolated.activate({
      plugins: [{manifest: invalidManifest, module: {activate: activateInvalid}, entryUrl: "/fixture/invalid.js", styles: []}],
      bindings: [], unavailableOptional: [],
    }));
    expect(caught).toMatchObject({code: "plugin_view_invalid"});
    await act(async () => isolated.deactivate(`invalid_source_actions_${index}`));
  }
});

it("isolates hidden background plugin views from unrelated switches and keeps libraryHost callbacks stable", async () => {
  const workbench = createRuntimePluginWorkbench({storage: localStorage});
  const manifest = decodePluginManifest({formatVersion: 1, id: "iso_reader", version: "1.0.0", apiVersion: 1,
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [{id: "source.catalog", version: 1}], consumes: {required: [], optional: []}});
  let latestHost: PluginWorkspaceHostProps | undefined;
  const libraryRenders = vi.fn();
  const secondaryRenders = vi.fn();
  const tertiaryRenders = vi.fn();
  const activate: RuntimePluginModule["activate"] = context => {
    context.registerView({
      id: "library", title: "Catalog", sourceRole: "reader",
      render: props => {
        libraryRenders(props.active);
        latestHost = props.workspace;
        return <div data-view="library">{props.active ? "on" : "off"}</div>;
      },
    });
  };
  const node = document.createElement("div"); document.body.append(node);
  const root = createRoot(node); roots.push(root);
  await act(async () => root.render(<WorkbenchApp composition={assembleWorkbench([])} runtimePlugins={workbench}/>));
  await act(() => workbench.activate({
    plugins: [{manifest, module: {activate}, entryUrl: "/iso/index.js", styles: []}],
    bindings: [], unavailableOptional: [],
  }));
  await act(async () => {
    workbench.views.register("iso_secondary", {id: "secondary", title: "Secondary", render: props => { secondaryRenders(props.active); return <div>secondary</div>; }});
    workbench.views.register("iso_tertiary", {id: "tertiary", title: "Tertiary", render: props => { tertiaryRenders(props.active); return <div>tertiary</div>; }});
  });

  // Start on library, capture initial libraryHost callback identities, then switch away to secondary.
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Catalog"]')!.click());
  expect(latestHost).toBeDefined();
  const initialCallbacks = {
    onNavigateTab: latestHost!.onNavigateTab,
    onSessionsChanged: latestHost!.onSessionsChanged,
    onSourceOpened: latestHost!.onSourceOpened,
    onItemOpened: latestHost!.onItemOpened,
  };
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Secondary"]')!.click());

  // Library is now hidden (active: false); switching among other views must cause 0 library rerenders.
  libraryRenders.mockClear();
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Tertiary"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Secondary"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Tertiary"]')!.click());
  expect(libraryRenders).not.toHaveBeenCalled();

  // While secondary is hidden, switching between tertiary and settings must cause 0 secondary rerenders.
  secondaryRenders.mockClear();
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Tertiary"]')!.click());
  expect(secondaryRenders).not.toHaveBeenCalled();

  // Returning to library rerenders it once and preserves libraryHost callback identities.
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Catalog"]')!.click());
  expect(libraryRenders).toHaveBeenCalledExactlyOnceWith(true);
  expect(latestHost!.onNavigateTab).toBe(initialCallbacks.onNavigateTab);
  expect(latestHost!.onSessionsChanged).toBe(initialCallbacks.onSessionsChanged);
  expect(latestHost!.onSourceOpened).toBe(initialCallbacks.onSourceOpened);
  expect(latestHost!.onItemOpened).toBe(initialCallbacks.onItemOpened);

  // Visit Plugin Hub once so it stays mounted in the background, then leave it.
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="插件中心"]')!.click());
  await vi.waitFor(() => expect(effects.pluginHubRenders).toHaveBeenLastCalledWith(true, expect.any(Function)));
  const pluginHubCallback = effects.pluginHubRenders.mock.lastCall?.[1];
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Catalog"]')!.click());
  expect(effects.pluginHubRenders).toHaveBeenLastCalledWith(false, pluginHubCallback);

  // While Plugin Hub is hidden in the background, switching views and library tabs must cause 0 PluginHubWorkspace rerenders.
  effects.pluginHubRenders.mockClear();
  await act(async () => latestHost!.onNavigateTab("pdf:1"));
  await act(async () => latestHost!.onNavigateTab("library"));
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Secondary"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Tertiary"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Catalog"]')!.click());
  expect(effects.pluginHubRenders).not.toHaveBeenCalled();

  // Visit Settings and Notes once so both stay retained in the background, then leave them.
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click());
  await vi.waitFor(() => expect(effects.settingsRenders).toHaveBeenLastCalledWith(true));
  await act(async () => { window.dispatchEvent(new Event("research-assistant:open-notes")); });
  await vi.waitFor(() => expect(effects.noteWorkspaceRenders).toHaveBeenLastCalledWith(true));
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Catalog"]')!.click());
  expect(effects.settingsRenders).toHaveBeenLastCalledWith(false);
  expect(effects.noteWorkspaceRenders).toHaveBeenLastCalledWith(false);

  // While Settings and CoreNoteWorkspace are hidden, unrelated switches must cause 0 rerenders.
  effects.settingsRenders.mockClear();
  effects.noteWorkspaceRenders.mockClear();
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Secondary"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Tertiary"]')!.click());
  await act(async () => node.querySelector<HTMLButtonElement>('button[aria-label="Catalog"]')!.click());
  expect(effects.settingsRenders).not.toHaveBeenCalled();
  expect(effects.noteWorkspaceRenders).not.toHaveBeenCalled();
});
