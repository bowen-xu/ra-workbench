// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAppRuntime, selectAppRuntime, type AppRuntime } from "../../core/runtime/appRuntime";
import { agentCatalogGateway, agentSessionGateway } from "../../core/services/agentGateway";
import { agentContextGateway } from "../../core/services/agentContextGateway";
import { PreviewWorkbench } from "./PreviewWorkbench";

vi.mock("../WorkbenchApp", () => ({
  WorkbenchApp: () => <div data-testid="mock-workbench-app" />,
}));

vi.mock("../runtime/plugins/runtimePluginWorkbench", () => ({
  createRuntimePluginWorkbench: () => ({
    activate: vi.fn(async () => undefined),
    completeInitialLoad: vi.fn(),
    dispose: vi.fn(async () => undefined),
  }),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalRuntime = getAppRuntime();

afterEach(() => {
  selectAppRuntime(originalRuntime);
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

async function emptyPlugins() {
  return { plugins: [], bindings: new Map(), unavailableOptional: [] };
}

describe("PreviewWorkbench default mock Agent gateways", () => {
  it("installs mock Agent gateways in browser preview mode, preserves caller overrides, and restores on unmount", async () => {
    const customCatalogList = vi.fn(async () => ({ schemaVersion: 1 as const, conversations: [], next: null }));
    const priorRuntime: AppRuntime = {
      mode: "browser",
      storage: localStorage,
      gateways: {
        agentCatalogGateway: {
          list: customCatalogList,
          rename: vi.fn(),
          renameStatus: vi.fn(),
        },
      },
      dispose() {},
    };
    selectAppRuntime(priorRuntime);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<PreviewWorkbench loadPlugins={emptyPlugins} />);
    });

    const conversationId = "99999999-9999-4999-8999-999999999999";
    const requestId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const session = await agentSessionGateway.create(conversationId);
    expect(session.conversationId).toBe(conversationId);

    const preview = await agentContextGateway.prepare({
      conversationId,
      requestId,
      text: "预览提问",
      resources: [],
    });
    const started = await agentContextGateway.start(preview);
    expect(started.turnId).toBe(preview.turnId);

    await agentCatalogGateway.list({ archived: false, limit: 10, before: null, binding: null });
    expect(customCatalogList).toHaveBeenCalledOnce();

    await act(async () => {
      root.unmount();
    });
    expect(getAppRuntime()).toBe(priorRuntime);
  });

  it("never overrides gateways when runtime mode is desktop", async () => {
    const desktopRuntime: AppRuntime = {
      mode: "desktop",
      storage: localStorage,
      gateways: {},
      dispose() {},
    };
    selectAppRuntime(desktopRuntime);

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<PreviewWorkbench loadPlugins={emptyPlugins} />);
    });

    expect(getAppRuntime()).toBe(desktopRuntime);
    expect(getAppRuntime().gateways.agentSessionGateway).toBeUndefined();

    await act(async () => {
      root.unmount();
    });
  });
});
