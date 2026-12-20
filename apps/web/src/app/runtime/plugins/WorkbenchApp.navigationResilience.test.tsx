// @vitest-environment happy-dom
import {act, useEffect, type ReactNode} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {decodePluginManifest, WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginActivationContext, PluginWorkspaceHostProps} from "@research-assistant/workbench-sdk/activation";
import type {LoadedRuntimePlugin, RuntimePluginLoadResult} from "../../../core/runtime/plugins/loader";
import {getReaderCloseCoordinator, LEAVE_VIEW_BUDGET_MS} from "../../../core/workspace/DocumentCloseCoordinator";
import {WorkbenchApp} from "../../WorkbenchApp";
import {assembleWorkbench} from "../../workbenchComposition";
import {createRuntimePluginWorkbench, type RuntimePluginWorkbench} from "./runtimePluginWorkbench";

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
  activeId: undefined, surface: null, deactivate() {}, forgetOwner() {}, restoreOwner() {},
})}));
vi.mock("../../../core/features/notes/workspace/useNoteDocumentTabHost", () => ({useNoteDocumentTabHost: () => undefined}));
vi.mock("../../../core/public/noteWorkspace", () => ({CoreNoteWorkspace: () => null,
  CoreNoteWorkspaceHost: ({children}: {children: ReactNode}) => children}));
vi.mock("../../../core/features/agent/AgentCanvasShell", () => ({AgentCanvasShell: ({children}: {children: ReactNode}) => children}));
vi.mock("../../notes/ReadingNoteFloatingPanel", () => ({ReadingNoteFloatingPanel: () => null}));
vi.mock("../../../core/features/settings/SettingsWorkspace", () => ({SettingsWorkspace: ({active}: {active?: boolean}) =>
  <span data-settings-active={String(Boolean(active))}>Core settings</span>}));
vi.mock("../../../core/features/settings/PluginHubWorkspace", () => ({PluginHubWorkspace: ({active}: {active?: boolean}) =>
  <span data-plugins-active={String(Boolean(active))}>Core plugins</span>}));
vi.mock("../../../core/components/AppToaster", () => ({AppToaster: () => null}));
vi.mock("../../../core/components/PreviewResetControl", () => ({PreviewResetControl: () => null}));
vi.mock("../../../core/components/NotesPreviewControl", () => ({NotesPreviewControl: () => null}));
vi.mock("../../../core/components/NoteRecoveryPreviewControl", () => ({NoteRecoveryPreviewControl: () => null}));

const roots: Root[] = [];
const workbenches: RuntimePluginWorkbench[] = [];
const unregisters: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const unregister of unregisters.splice(0)) unregister();
  for (const workbench of workbenches.splice(0)) await act(async () => workbench.dispose());
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function manifestOf(id: string, extra: Record<string, unknown> = {}) {
  return decodePluginManifest({
    formatVersion: 1, id, version: "1.0.0", apiVersion: 1,
    entry: "assets/index.js", styles: [], uiRuntime: WORKBENCH_UI_RUNTIME,
    dependencies: {required: [], optional: []}, provides: [], consumes: {required: [], optional: []},
    ...extra,
  });
}

function viewPlugin(id: string, viewId: string, title: string,
  render?: (props: {active: boolean; workspace?: PluginWorkspaceHostProps}) => ReactNode,
  extraManifest: Record<string, unknown> = {},
  extraView: Record<string, unknown> = {}): LoadedRuntimePlugin {
  return {
    manifest: manifestOf(id, extraManifest),
    entryUrl: `/fixtures/${id}/index.js`,
    styles: [],
    module: {
      activate(context: PluginActivationContext) {
        context.registerView({
          id: viewId, title, ...extraView,
          render: props => render ? render(props) : <span data-nav-view={viewId} data-active={String(props.active)}>{title}</span>,
        });
      },
    },
  };
}

function loadResult(plugins: readonly LoadedRuntimePlugin[], extra: Partial<RuntimePluginLoadResult> = {}): RuntimePluginLoadResult {
  return {plugins, bindings: [], unavailableOptional: [], ...extra};
}

async function mountApp(options: {isolateActivationFailures?: boolean} = {}) {
  const workbench = createRuntimePluginWorkbench({storage: localStorage, ...options});
  workbenches.push(workbench);
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  roots.push(root);
  await act(async () => root.render(<WorkbenchApp composition={assembleWorkbench([])} runtimePlugins={workbench}/>));
  const clickNav = async (label: string) => {
    const button = node.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    expect(button, `nav button "${label}" should exist`).not.toBeNull();
    await act(async () => { button!.click(); });
  };
  return {workbench, node, clickNav};
}

it("switches to settings, plugins, and other views within budget even when hidden/floating or leaving boundaries hang", async () => {
  vi.useFakeTimers();
  const app = await mountApp();
  await act(async () => app.workbench.activate(loadResult([
    viewPlugin("alpha_plugin", "alpha", "Alpha", undefined, {}, {priority: 200}),
    viewPlugin("beta_plugin", "beta", "Beta", undefined, {}, {priority: 100}),
  ])));
  // Hidden view and floating window boundaries never resolve.
  const never = () => new Promise<never>(() => undefined);
  unregisters.push(getReaderCloseCoordinator().register("beta:hanging", {
    surface: {kind: "view", viewId: "beta", pluginId: "beta_plugin"}, isActive: () => false, prepare: never, commit: vi.fn(),
  }));
  unregisters.push(getReaderCloseCoordinator().register("floating:hanging", {
    surface: {kind: "floating"}, isActive: () => false, prepare: never, commit: vi.fn(),
  }));
  // Switching from alpha (no hanging boundary of its own) to settings happens immediately.
  await app.clickNav("设置");
  expect(app.node.querySelector('[data-settings-active="true"]')).not.toBeNull();
  // Switch back to alpha, then add a hanging legacy prepare on alpha itself.
  await app.clickNav("Alpha");
  expect(app.node.querySelector('[data-nav-view="alpha"]')?.getAttribute("data-active")).toBe("true");
  unregisters.push(getReaderCloseCoordinator().register("alpha:hanging", {
    surface: {kind: "view", viewId: "alpha", pluginId: "alpha_plugin"}, isActive: () => true, prepare: never, commit: vi.fn(),
  }));
  // Switching to Beta and Plugins still completes within the leave budget.
  await app.clickNav("Beta");
  await act(async () => { await vi.advanceTimersByTimeAsync(LEAVE_VIEW_BUDGET_MS); });
  expect(app.node.querySelector('[data-nav-view="beta"]')?.getAttribute("data-active")).toBe("true");
  await app.clickNav("插件中心");
  await act(async () => { await vi.advanceTimersByTimeAsync(LEAVE_VIEW_BUDGET_MS); });
  expect(app.node.querySelector('[data-plugins-active="true"]')).not.toBeNull();
});

it("aborts a superseded navigation when the user clicks another destination before leave finishes", async () => {
  const app = await mountApp();
  await act(async () => app.workbench.activate(loadResult([
    viewPlugin("alpha_plugin", "alpha", "Alpha", undefined, {}, {priority: 200}),
    viewPlugin("beta_plugin", "beta", "Beta", undefined, {}, {priority: 100}),
  ])));
  const signals: AbortSignal[] = [];
  let releaseFirst!: () => void;
  let calls = 0;
  unregisters.push(getReaderCloseCoordinator().register("alpha:slow", {
    surface: {kind: "view", viewId: "alpha", pluginId: "alpha_plugin"},
    isActive: () => true,
    onLeaveView: ({signal}) => {
      signals.push(signal);
      calls += 1;
      if (calls === 1) return new Promise<boolean>(resolve => { releaseFirst = () => resolve(true); });
      return true;
    },
    prepare: async () => true,
    commit: vi.fn(),
  }));
  await app.clickNav("Beta");
  expect(signals).toHaveLength(1);
  expect(signals[0]!.aborted).toBe(false);
  // Click Settings while leave for Beta is still pending.
  await app.clickNav("设置");
  expect(signals[0]!.aborted).toBe(true);
  expect(app.node.querySelector('[data-settings-active="true"]')).not.toBeNull();
  // Resolving the aborted first leave must not yank the user back to Beta.
  await act(async () => { releaseFirst(); await Promise.resolve(); });
  expect(app.node.querySelector('[data-settings-active="true"]')).not.toBeNull();
  expect(app.node.querySelector('[data-nav-view="beta"]')?.getAttribute("data-active")).toBe("false");
});

it("does not cancel a cross-view switch when same-view tab reconciliation updates the location mid-leave", async () => {
  let capturedHost: PluginWorkspaceHostProps | undefined;
  const app = await mountApp();
  await act(async () => app.workbench.activate(loadResult([
    viewPlugin("reader_fixture", "library", "文献", props => {
      capturedHost = props.workspace;
      return <span data-nav-view="library" data-active={String(props.active)}>文献</span>;
    }, {provides: [{id: "source.catalog", version: 1}]}, {priority: 200, sourceRole: "reader", restore: {homeTabId: "library", readActiveTabId: () => "library"}}),
    viewPlugin("beta_plugin", "beta", "Beta", undefined, {}, {priority: 100}),
  ])));
  expect(capturedHost).toBeDefined();
  let releaseLeave!: () => void;
  unregisters.push(getReaderCloseCoordinator().register("library:slow", {
    surface: {kind: "view", viewId: "library", pluginId: "reader_fixture"},
    isActive: () => true,
    onLeaveView: () => new Promise<boolean>(resolve => { releaseLeave = () => resolve(true); }),
    prepare: async () => true,
    commit: vi.fn(),
  }));
  await app.clickNav("Beta");
  // Same-view tab sync happens while leaveView is still pending.
  await act(async () => { capturedHost!.onNavigateTab("tab-2"); });
  await act(async () => { releaseLeave(); await Promise.resolve(); });
  expect(app.node.querySelector('[data-nav-view="beta"]')?.getAttribute("data-active")).toBe("true");
});

it("keeps a failed deferred view routable with a diagnostic card and mounts it after retry succeeds", async () => {
  const app = await mountApp({isolateActivationFailures: true});
  let attempt = 0;
  const deferredManifest = manifestOf("lazy_plugin", {
    activationEvents: ["onView:lazy-view"],
    contributes: {views: [{id: "lazy-view", title: "懒加载视图", priority: 100}]},
  });
  app.workbench.attachDeferredActivator(async () => {
    attempt += 1;
    if (attempt === 1) throw new Error("backend_unreachable: Core IPC timeout");
    await app.workbench.activateDeferred(loadResult([
      viewPlugin("lazy_plugin", "lazy-view", "懒加载视图", undefined, {
        activationEvents: ["onView:lazy-view"],
        contributes: {views: [{id: "lazy-view", title: "懒加载视图", priority: 100}]},
      }),
    ]));
  });
  await act(async () => app.workbench.activate(loadResult([
    viewPlugin("alpha_plugin", "alpha", "Alpha", undefined, {}, {priority: 200}),
  ], {deferred: [{manifest: deferredManifest, packageKey: "a".repeat(64), activationEvents: ["onView:lazy-view"]}]})));
  await app.clickNav("懒加载视图");
  // Entry stays in the sidebar and main area shows the diagnostic card instead of bouncing home.
  expect(app.node.querySelector('button[aria-label="懒加载视图"]')).not.toBeNull();
  const alert = app.node.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("backend_unreachable: Core IPC timeout");
  const retryButton = alert?.querySelector<HTMLButtonElement>("button");
  expect(retryButton?.textContent).toContain("重试加载");
  await act(async () => { retryButton!.click(); await Promise.resolve(); });
  expect(app.node.querySelector('[data-nav-view="lazy-view"]')?.getAttribute("data-active")).toBe("true");
});

it("surfaces sessionOwner render failure in the main area with a reopen button instead of an endless skeleton", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let shouldFail = true;
    const OwnerRuntime = ({onReady}: {onReady: (binding: {Scope: ({children}: {children: ReactNode}) => ReactNode; prepareClose: () => Promise<boolean>}) => () => void}) => {
      if (shouldFail) throw Object.assign(new Error("owner init failed"), {code: "owner_runtime_boom"});
      useEffect(() => onReady({Scope: ({children}) => <>{children}</>, prepareClose: async () => true}), [onReady]);
      return null;
    };
    const app = await mountApp();
    await act(async () => app.workbench.activate(loadResult([{
      packageKey: "a".repeat(64),
      manifest: {
        formatVersion: 3 as const,
        id: "owner_plugin",
        version: "1.0.0",
        apiVersion: 1 as const,
        entry: "assets/index.js",
        styles: [],
        uiRuntime: WORKBENCH_UI_RUNTIME,
        dependencies: {required: [], optional: []},
        provides: [],
        consumes: {required: [], optional: []},
        agent: {submissionKinds: [{kind: "owner-session", label: "Owner"}]},
      },
      entryUrl: "/fixtures/owner_plugin/index.js",
      styles: [],
      module: {
        activate(context: PluginActivationContext) {
          context.registerView({
            id: "owner-view", title: "所有者视图", priority: 200,
            sessionOwner: {Runtime: OwnerRuntime},
            sessions: [{kind: "owner-session", Session: () => null}],
            render: ({active}) => <span data-nav-view="owner-view" data-active={String(active)}>已恢复内容</span>,
          });
        },
      },
    }])));
    const alert = app.node.querySelector('.registered-workspace-host [role="alert"]');
    expect(alert?.textContent).toContain("owner_runtime_boom");
    expect(app.node.querySelector('.registered-workspace-host [aria-busy="true"]')).toBeNull();
    shouldFail = false;
    const reopen = alert?.querySelector<HTMLButtonElement>("button");
    expect(reopen?.textContent).toContain("重新打开");
    await act(async () => { reopen!.click(); await Promise.resolve(); });
    expect(app.node.querySelector('[data-nav-view="owner-view"]')?.textContent).toBe("已恢复内容");
  } finally {
    consoleError.mockRestore();
  }
});
