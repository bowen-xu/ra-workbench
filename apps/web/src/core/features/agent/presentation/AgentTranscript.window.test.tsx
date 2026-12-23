// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentTranscript } from "./AgentTranscript";
import { AgentPanel } from "./AgentPanel";
import type { AgentMessageView } from "./AgentMessageView";

function makeTurnMessages(startTurn: number, count: number): AgentMessageView[] {
  const result: AgentMessageView[] = [];
  for (let i = startTurn; i < startTurn + count; i++) {
    const turnId = `turn-${i}`;
    result.push(
      {
        id: `${turnId}/user`,
        turnId,
        role: "user",
        content: `用户问题 ${i}`,
      },
      {
        id: `${turnId}/assistant`,
        turnId,
        role: "assistant",
        content: `助手回答 ${i}`,
        turnFinished: true,
      },
    );
  }
  return result;
}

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
  vi.restoreAllMocks();
});

describe("AgentTranscript incremental tail-window loading & bounded virtual DOM", () => {
  it("triggers onLoadEarlier when scrolling near the top (scrollTop <= 240) and supports manual fallback button", async () => {
    const onLoadEarlier = vi.fn(async () => true);
    const messages = makeTurnMessages(20, 12);

    await act(async () => {
      root.render(
        <div className="agent-messages" style={{ height: 400, overflow: "auto" }}>
          <AgentTranscript
            messages={messages}
            isRunning={false}
            conversationScopeKey="conv-long"
            hasEarlierTurns
            loadingEarlier={false}
            onLoadEarlier={onLoadEarlier}
          />
        </div>,
      );
    });

    const pane = container.querySelector<HTMLDivElement>(".agent-messages")!;
    const fallbackButton = container.querySelector<HTMLButtonElement>(".agent-transcript-load-earlier")!;
    expect(fallbackButton).not.toBeNull();
    expect(fallbackButton.textContent).toBe("加载更早消息");

    // Scrolling above the threshold does not trigger.
    pane.scrollTop = 500;
    await act(async () => pane.dispatchEvent(new Event("scroll")));
    expect(onLoadEarlier).not.toHaveBeenCalled();

    // Scrolling within <= 240px triggers onLoadEarlier once for the current earliest round.
    pane.scrollTop = 180;
    await act(async () => pane.dispatchEvent(new Event("scroll")));
    await act(async () => pane.dispatchEvent(new Event("scroll")));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);

    // Loading indicator replaces the button while loadingEarlier is true.
    await act(async () => {
      root.render(
        <div className="agent-messages" style={{ height: 400, overflow: "auto" }}>
          <AgentTranscript
            messages={messages}
            isRunning={false}
            conversationScopeKey="conv-long"
            hasEarlierTurns
            loadingEarlier
            onLoadEarlier={onLoadEarlier}
          />
        </div>,
      );
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe("正在加载更早消息…");
    expect(container.querySelector(".agent-transcript-load-earlier")).toBeNull();
  });

  it("shifts the virtual window cleanly on head prepend and keeps mounted DOM nodes strictly bounded regardless of in-memory turn count", async () => {
    const initialMessages = makeTurnMessages(30, 20); // turn-30 .. turn-49 (20 turns)

    await act(async () => {
      root.render(
        <div className="agent-messages" style={{ height: 400, overflow: "auto" }}>
          <AgentTranscript
            messages={initialMessages}
            isRunning={false}
            conversationScopeKey="conv-bounded"
            hasEarlierTurns
          />
        </div>,
      );
    });

    const initialRows = [...container.querySelectorAll<HTMLElement>("[data-transcript-row]")];
    // Default unmeasured tail window mounts only the trailing 8 turns, NOT all 20.
    expect(initialRows.length).toBeLessThanOrEqual(10);
    const initialIds = initialRows.map(node => node.dataset.transcriptRow);
    expect(initialIds).toContain("turn-49");
    expect(initialIds).not.toContain("turn-30");

    // Prepend 30 earlier turns in memory (turn-0 .. turn-49 = 50 turns total).
    const expandedMessages = [...makeTurnMessages(0, 30), ...initialMessages];
    await act(async () => {
      root.render(
        <div className="agent-messages" style={{ height: 400, overflow: "auto" }}>
          <AgentTranscript
            messages={expandedMessages}
            isRunning={false}
            conversationScopeKey="conv-bounded"
            hasEarlierTurns={false}
          />
        </div>,
      );
    });

    const afterPrependRows = [...container.querySelectorAll<HTMLElement>("[data-transcript-row]")];
    // Loading 50 turns into memory MUST NOT render 50 turns into the DOM!
    expect(afterPrependRows.length).toBeLessThanOrEqual(12);
    const afterIds = afterPrependRows.map(node => node.dataset.transcriptRow);
    // The previously visible tail rows remain mounted (shifted cleanly by +30).
    expect(afterIds).toContain("turn-49");
    expect(afterIds).not.toContain("turn-0");
  });

  it("requests targeted onLoadEarlier when searchTarget is not in the loaded tail window and resolves once prepended", async () => {
    const tailMessages = makeTurnMessages(20, 10); // turn-20 .. turn-29
    const earlierMessages = makeTurnMessages(0, 20); // turn-0 .. turn-19
    const searchTarget = { requestId: 1, turnId: "turn-2" } as const;
    const onLoadEarlier = vi.fn(async () => true);

    await act(async () => {
      root.render(
        <AgentPanel
          open
          independentContext
          approvalConversationId="conv-search"
          historyReady
          messages={tailMessages}
          hasEarlierTurns
          loadingEarlier={false}
          onLoadEarlier={onLoadEarlier}
          searchTarget={searchTarget}
        />,
      );
    });

    // Must request targeted loadEarlier instead of reporting "未找到".
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    expect(onLoadEarlier).toHaveBeenCalledWith({ targetTurnId: "turn-2" });
    expect(container.textContent).not.toContain("未找到分支来源轮次");

    // Once earlier turns are prepended into messages, searchTarget locates turn-2 and clears feedback.
    await act(async () => {
      root.render(
        <AgentPanel
          open
          independentContext
          approvalConversationId="conv-search"
          historyReady
          messages={[...earlierMessages, ...tailMessages]}
          hasEarlierTurns={false}
          loadingEarlier={false}
          onLoadEarlier={onLoadEarlier}
          searchTarget={searchTarget}
        />,
      );
    });

    expect(container.querySelector('[data-agent-message-id="turn-2/assistant"]')).not.toBeNull();
    expect(container.textContent).not.toContain("未找到分支来源轮次");
    expect(container.textContent).not.toContain("正在加载来源轮次");
  });
});
