// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentResourceSettings } from "../../settings/AgentResourceSettings";
import { AgentComposerAddMenu } from "./AgentComposerAddMenu";
import { AgentPanel, type AgentSubmitOptions } from "./AgentPanel";
import { toolActivityRows, toolActivitySummary, toolLabel } from "./toolActivityModel";
import { agentWebAccessGateway } from "../../../public/agent";
import type { agentResourceManagementGateway } from "../../../services/agentResourceManagementGateway";
import type { agentMcpGateway, agentSkillCatalogGateway } from "../../../services/agentGateway";

describe("Agent external web access UI & presentation", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("loads and toggles the global web access switch in AgentResourceSettings", async () => {
    const getWebAccessPolicy = vi.fn(async () => ({
      globalEnabled: true,
      conversationOverride: "inherit" as const,
      effectiveEnabled: true,
    }));
    const setGlobalWebAccess = vi.fn(async (enabled: boolean) => ({
      globalEnabled: enabled,
      conversationOverride: "inherit" as const,
      effectiveEnabled: enabled,
    }));
    const gateway = {
      chooseSkillDirectory: vi.fn(async () => null),
      executionHosts: vi.fn(async () => []),
      authorizeShell: vi.fn(async () => undefined),
      scan: vi.fn(),
      install: vi.fn(),
      cancel: vi.fn(),
      remove: vi.fn(),
      readMcp: vi.fn(async () => "schema_version = 1\n"),
      saveMcp: vi.fn(async () => undefined),
      credential: vi.fn(async () => undefined),
      getWebAccessPolicy,
      setGlobalWebAccess,
      setConversationWebAccess: vi.fn(),
    } as unknown as typeof agentResourceManagementGateway;
    const skills = {
      list: vi.fn(async () => ({ skills: [], errors: [] })),
      setEnabled: vi.fn(),
    } as unknown as typeof agentSkillCatalogGateway;
    const tools = {
      list: vi.fn(async () => []),
      install: vi.fn(),
      revoke: vi.fn(),
    } as unknown as typeof agentMcpGateway;

    await act(async () => {
      root.render(<AgentResourceSettings gateway={gateway} skills={skills} tools={tools} active />);
    });

    const toggle = host.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="允许访问外部网页"]');
    expect(toggle).not.toBeNull();
    expect(getWebAccessPolicy).toHaveBeenCalledTimes(1);
    expect(toggle?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      toggle?.click();
    });
    expect(setGlobalWebAccess).toHaveBeenCalledWith(false);
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
  });

  it("shows and toggles per-conversation web access in AgentComposerAddMenu", async () => {
    const onWebAccessToggle = vi.fn();
    await act(async () => {
      root.render(
        <AgentComposerAddMenu
          contextScope="workspace"
          disabled={false}
          goalMode={false}
          sourceRetrievalAvailable={false}
          includeSourceRetrieval={false}
          onContextScopeChange={vi.fn()}
          onGoalModeChange={vi.fn()}
          onIncludeSourceRetrievalChange={vi.fn()}
          webAccessEnabled={true}
          webAccessOverridden={false}
          onWebAccessToggle={onWebAccessToggle}
        />,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="添加上下文和工具"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });

    const findItem = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        el => el.getAttribute("aria-label") === "外部网页访问",
      ) ?? null;

    const item = findItem();
    expect(item).not.toBeNull();
    expect(item?.textContent).toContain("已启用");
    expect(item?.textContent).not.toContain("本对话");

    await act(async () => {
      item?.click();
    });
    expect(onWebAccessToggle).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(
        <AgentComposerAddMenu
          contextScope="workspace"
          disabled={false}
          goalMode={false}
          sourceRetrievalAvailable={false}
          includeSourceRetrieval={false}
          onContextScopeChange={vi.fn()}
          onGoalModeChange={vi.fn()}
          onIncludeSourceRetrievalChange={vi.fn()}
          webAccessEnabled={false}
          webAccessOverridden={true}
          onWebAccessToggle={onWebAccessToggle}
        />,
      );
    });
    await act(async () => {
      trigger?.click();
    });

    const overriddenItem = findItem();
    expect(overriddenItem?.textContent).toContain("已禁用 · 本对话");
  });

  it("maps research_fetch_webpage label, url detail, and summary in toolActivityModel", () => {
    expect(toolLabel("research_fetch_webpage")).toBe("读取网页");
    const rows = toolActivityRows([
      {
        type: "tool-call",
        callId: "call-1",
        name: "research_fetch_webpage",
        content: JSON.stringify({ url: "https://example.org/article" }),
      },
      {
        type: "tool-result",
        callId: "call-1",
        name: "research_fetch_webpage",
        content: JSON.stringify({ content: "ok" }),
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.label).toBe("读取网页");
    expect(rows[0]?.detail).toBe("https://example.org/article");
    expect(toolActivitySummary(rows)).toBe("读取网页");
  });

  it("passes pending webAccessMode on first submit for a new conversation without racing setConversation", async () => {
    const getPolicySpy = vi.spyOn(agentWebAccessGateway, "getPolicy").mockResolvedValue({
      globalEnabled: true,
      conversationOverride: "inherit",
      effectiveEnabled: true,
    });
    const setConversationSpy = vi.spyOn(agentWebAccessGateway, "setConversation").mockResolvedValue({
      globalEnabled: true,
      conversationOverride: "deny",
      effectiveEnabled: false,
    });
    const onSubmit = vi.fn<(_message: string, _options: AgentSubmitOptions) => void>();

    try {
      await act(async () => {
        root.render(
          <AgentPanel
            open
            draft="请读这个链接"
            approvalConversationId="pending-conv-1"
            conversationPending
            onSubmit={onSubmit}
          />,
        );
      });

      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="添加上下文和工具"]');
      await act(async () => {
        trigger?.click();
      });
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        el => el.getAttribute("aria-label") === "外部网页访问",
      );
      expect(item?.textContent).toContain("已启用");

      await act(async () => {
        item?.click();
      });
      // Pending conversation must not call setConversation prematurely before conversation creation.
      expect(setConversationSpy).not.toHaveBeenCalled();

      const form = host.querySelector("form.agent-composer")!;
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit.mock.calls[0]?.[1].webAccessMode).toBe("deny");
    } finally {
      getPolicySpy.mockRestore();
      setConversationSpy.mockRestore();
    }
  });

  it("discards unsent draft web access override when switching to an existing conversation", async () => {
    const getPolicySpy = vi.spyOn(agentWebAccessGateway, "getPolicy").mockImplementation(async () => ({
      globalEnabled: true,
      conversationOverride: "inherit",
      effectiveEnabled: true,
    }));
    const setConversationSpy = vi.spyOn(agentWebAccessGateway, "setConversation").mockResolvedValue({
      globalEnabled: true,
      conversationOverride: "deny",
      effectiveEnabled: false,
    });

    try {
      await act(async () => {
        root.render(<AgentPanel open draft="" />);
      });

      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="添加上下文和工具"]');
      await act(async () => {
        trigger?.click();
      });
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        el => el.getAttribute("aria-label") === "外部网页访问",
      );
      await act(async () => {
        item?.click();
      });
      expect(setConversationSpy).not.toHaveBeenCalled();

      // Switch to an existing historical conversation without submitting.
      await act(async () => {
        root.render(<AgentPanel open draft="" approvalConversationId="conv-existing-b" />);
      });

      // Must never write the unsent draft override onto conv-existing-b.
      expect(setConversationSpy).not.toHaveBeenCalled();
      expect(getPolicySpy).toHaveBeenCalledWith("conv-existing-b");

      await act(async () => {
        host.querySelector<HTMLButtonElement>('button[aria-label="添加上下文和工具"]')?.click();
      });
      const updatedItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        el => el.getAttribute("aria-label") === "外部网页访问",
      );
      expect(updatedItem?.textContent).toContain("已启用");
      expect(updatedItem?.textContent).not.toContain("本对话");
    } finally {
      getPolicySpy.mockRestore();
      setConversationSpy.mockRestore();
    }
  });
});
