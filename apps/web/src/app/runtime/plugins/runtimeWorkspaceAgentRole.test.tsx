// @vitest-environment happy-dom
import {act, useEffect, useSyncExternalStore} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {WORKBENCH_UI_RUNTIME} from "@research-assistant/workbench-sdk";
import type {PluginActivationContext, PluginSessionOwnerProps} from "@research-assistant/workbench-sdk/activation";
import {getReaderCloseCoordinator} from "../../../core/public/workbench";
import {createRuntimePluginWorkbench, type RuntimePluginWorkbench} from "./runtimePluginWorkbench";
import {useRuntimeWorkspaceAgentRole, type RuntimeWorkspaceAgentRole} from "./runtimeWorkspaceAgentRole";

(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function createPlugin(pluginId: string, Runtime: React.ComponentType<PluginSessionOwnerProps>) {
  return {
    packageKey: "a".repeat(64),
    entryUrl: `ra-workbench://app/plugins/${"a".repeat(64)}/entry.js`,
    styles: [],
    manifest: {
      formatVersion: 3 as const,
      id: pluginId,
      version: "1.0.0",
      apiVersion: 1 as const,
      entry: "entry.js",
      styles: [],
      uiRuntime: WORKBENCH_UI_RUNTIME,
      dependencies: {required: [], optional: []},
      provides: [],
      consumes: {required: [], optional: []},
      agent: {submissionKinds: [{kind: "demo-session", label: "Demo"}]},
    },
    module: {
      activate(ctx: PluginActivationContext) {
        ctx.registerView({
          id: "demo",
          title: "Demo",
          sessionOwner: {Runtime},
          sessions: [{kind: "demo-session", Session: () => null}],
          render: () => null,
        });
      },
    },
  };
}

describe("useRuntimeWorkspaceAgentRole failure visibility and retry", () => {
  it("exposes readFailure when a hidden sessionOwner host crashes and recovers via retry scoped to that plugin", async () => {
    let shouldCrash = true;
    const Scope = ({children}: {children: React.ReactNode}) => <>{children}</>;
    function FlakyOwnerRuntime({onReady}: PluginSessionOwnerProps) {
      if (shouldCrash) {
        throw Object.assign(new Error("owner render timeout"), {code: "owner_init_boom"});
      }
      useEffect(() => onReady({Scope, prepareClose: async () => true}), [onReady]);
      return null;
    }

    const workbench = createRuntimePluginWorkbench({storage: localStorage});
    const releaseNav = workbench.attachNavigation({open: async () => undefined, prepareClose: async () => true});
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Register an unrelated plugin's close boundary that would veto prepareAll().
    const unrelatedPrepare = vi.fn(async () => false);
    const releaseUnrelated = getReaderCloseCoordinator().register("unrelated:1", {
      surface: {kind: "view", viewId: "other", pluginId: "other_plugin"},
      isActive: () => true,
      prepare: unrelatedPrepare,
      commit: () => undefined,
    });
    const ownPrepare = vi.fn(async () => true);
    const releaseOwn = getReaderCloseCoordinator().register("owner:1", {
      surface: {kind: "view", viewId: "demo", pluginId: "owner_plugin"},
      isActive: () => true,
      prepare: ownPrepare,
      commit: () => undefined,
    });

    let latestRole!: RuntimeWorkspaceAgentRole;
    function Harness({wb}: {readonly wb: RuntimePluginWorkbench}) {
      const views = useSyncExternalStore(wb.views.subscribe, wb.views.getSnapshot);
      const statuses = useSyncExternalStore(wb.subscribe, wb.getSnapshot);
      const role = useRuntimeWorkspaceAgentRole(wb, views, statuses);
      latestRole = role;
      return <div hidden>{role.host}</div>;
    }

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    try {
      await workbench.activate({
        plugins: [createPlugin("owner_plugin", FlakyOwnerRuntime)],
        bindings: [],
        unavailableOptional: [],
      });
      await act(async () => {
        root.render(<Harness wb={workbench} />);
      });

      const registration = workbench.views.getSnapshot()[0]!;
      expect(latestRole.readBinding(registration)).toBeUndefined();
      const failure = latestRole.readFailure(registration);
      expect(failure).toBeDefined();
      expect(failure?.code).toBe("owner_init_boom");
      expect(failure?.message).toContain("plugin_view_render_failed");
      expect(failure?.message).toContain("pluginId=owner_plugin");
      expect(failure?.message).toContain("viewId=demo");

      // If the plugin's own close boundary vetoes, retry rejects and keeps failure visible.
      ownPrepare.mockResolvedValueOnce(false);
      await expect(latestRole.retry(registration)).rejects.toThrow("plugin_view_recovery_blocked");
      expect(latestRole.readFailure(registration)).toEqual(failure);
      expect(unrelatedPrepare).not.toHaveBeenCalled();

      // When the plugin's own close boundary approves, retry remounts and publishes binding
      // without touching the unrelated plugin's boundary.
      shouldCrash = false;
      await act(async () => {
        await latestRole.retry(registration);
      });
      expect(unrelatedPrepare).not.toHaveBeenCalled();
      expect(ownPrepare).toHaveBeenCalledTimes(2);
      expect(latestRole.readFailure(registration)).toBeUndefined();
      expect(latestRole.readBinding(registration)).toBeDefined();
    } finally {
      consoleError.mockRestore();
      releaseOwn();
      releaseUnrelated();
      await act(async () => {
        await workbench.dispose();
      });
      releaseNav();
    }
  });
});
