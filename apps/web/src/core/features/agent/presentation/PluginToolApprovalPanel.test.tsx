/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginToolApprovalGateway, PluginToolApprovalRequest } from "../../../public/agent";
import { PluginToolApprovalPanel } from "./PluginToolApprovalPanel";

const CONVERSATION_ID = "20000000-0000-4000-8000-000000000099";

const SAMPLE_REQUEST: PluginToolApprovalRequest = {
  id: "20000000-0000-4000-8000-000000000101",
  conversationId: CONVERSATION_ID,
  callId: "call-purge-1",
  pluginId: "sample-plugin",
  toolName: "sample-plugin__purge_record",
  displayToolName: "purge_record",
  description: "永久清理指定记录及其历史快照。",
  argumentsJson: '{"recordId":"rec-42"}',
  riskLevel: "risky",
};

describe("PluginToolApprovalPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("renders pending risky tool approval card with shadcn buttons and dispatches allow_session decision", async () => {
    let pendingList: readonly PluginToolApprovalRequest[] = [SAMPLE_REQUEST];
    const decide = vi.fn(async (_convId: string, reqId: string) => {
      pendingList = pendingList.filter(item => item.id !== reqId);
    });
    const gateway: PluginToolApprovalGateway = {
      pending: vi.fn(async () => pendingList),
      decide,
    };

    await act(async () => {
      root.render(<PluginToolApprovalPanel conversationId={CONVERSATION_ID} gateway={gateway} />);
    });
    await act(async () => undefined);

    const section = container.querySelector('[aria-label="插件工具调用审批"]');
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("需要确认插件写入操作");
    expect(section?.textContent).toContain("sample-plugin · purge_record");
    expect(section?.textContent).toContain("永久清理指定记录及其历史快照。");
    expect(section?.textContent).toContain('"recordId": "rec-42"');

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button[data-slot="button"]')];
    expect(buttons.map(btn => btn.textContent?.trim())).toEqual(["拒绝", "本会话允许", "允许本次"]);

    const allowSessionBtn = buttons.find(btn => btn.textContent?.trim() === "本会话允许")!;
    await act(async () => {
      allowSessionBtn.click();
    });

    expect(decide).toHaveBeenCalledWith(CONVERSATION_ID, SAMPLE_REQUEST.id, "allow_session");
    expect(container.querySelector('[aria-label="插件工具调用审批"]')).toBeNull();
  });
});
