/** @vitest-environment happy-dom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { agentDraftInput, type AgentEvidenceInput } from "@research-assistant/core/agent";
import { AgentTranscript } from "./presentation/AgentTranscript";
import { AgentPendingSubmissionBubble } from "./AgentPendingSubmissionBubble";
import { AgentPendingSteeringBubbles } from "./AgentPendingSteeringBubbles";

const evidence: AgentEvidenceInput = {type: "annotation", source: "source://notes/note", title: "来源", text: "引用内容", comment: "批注内容"};
const input = agentDraftInput({text: "用户消息", bindings: [], evidence: [evidence]});
const message = {id: "turn/user", conversationId: "conversation", turnId: "turn", role: "user" as const,
  content: "用户消息", streaming: false, userInput: input};

it.each<[string, ReactNode]>([
  ["saved", <AgentTranscript messages={[message]} isRunning={false} />],
  ["pending submission", <AgentPendingSubmissionBubble messages={[]} pending={{id: "pending", conversationId: "conversation", text: "用户消息", userInput: input}} />],
  ["pending steering", <AgentPendingSteeringBubbles messages={[]} conversationId="conversation" direct={[{conversationId: "conversation", turnId: "turn", inputId: "user", text: "用户消息", userInput: input}]} />],
])("places the read-only annotation above the %s bubble and keeps it expandable", async (_kind, tree) => {
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(tree));
    const article = host.querySelector<HTMLElement>(".agent-message.user")!;
    const badge = article.querySelector<HTMLButtonElement>(".agent-evidence-disclosure")!;
    const bubble = article.querySelector<HTMLElement>(".agent-message-bubble")!;
    expect(badge.textContent).toBe("1 条批注");
    expect(bubble.contains(badge)).toBe(false);
    expect(badge.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bubble.textContent).toContain("用户消息");
    expect(article.querySelector('[aria-label="清除全部批注"]')).toBeNull();
    await act(async () => badge.click());
    expect(badge.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector('.agent-evidence-popover')?.textContent).toContain("批注内容");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("keeps the annotation badge single-line without calc(100% - 8px) squeeze and clamps selected text cleanly", async () => {
  (globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT: boolean}).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const selectedTextEvidence: AgentEvidenceInput = {type: "annotation", title: "对话选段", text: "这是一段很长的选中文本", comment: "批注内容"};
  const selectedTextMessage = {
    ...message,
    userInput: agentDraftInput({text: "用户消息", bindings: [], evidence: [selectedTextEvidence]}),
  };
  try {
    await act(async () => root.render(<AgentTranscript messages={[selectedTextMessage]} isRunning={false} />));
    const group = host.querySelector<HTMLElement>(".agent-user-message-evidence .agent-evidence-group");
    const badge = host.querySelector<HTMLButtonElement>(".agent-evidence-disclosure");
    expect(group).not.toBeNull();
    expect(badge).not.toBeNull();
    const evidenceCss = readFileSync(resolve(import.meta.dirname, "AgentEvidenceReferences.css"), "utf8");
    const userMessageCss = readFileSync(resolve(import.meta.dirname, "AgentUserMessage.css"), "utf8");
    const userGroupRule = userMessageCss.match(/\.agent-user-message-evidence\s+\.agent-evidence-group\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(userGroupRule).toMatch(/margin-inline-start:\s*0\s*;/);
    expect(userGroupRule).toMatch(/max-width:\s*100%\s*;/);
    const disclosureRule = evidenceCss.match(/\.agent-evidence-disclosure\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(disclosureRule).toMatch(/white-space:\s*nowrap\s*;/);
    await act(async () => badge!.click());
    const quote = document.querySelector<HTMLElement>(".agent-evidence-card .agent-evidence-selected-text");
    expect(quote).not.toBeNull();
    const quoteRule = evidenceCss.match(/\.agent-evidence-card\s+blockquote\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(quoteRule).toMatch(/display:\s*-webkit-box\s*;/);
    expect(quoteRule).toMatch(/-webkit-box-orient:\s*vertical\s*;/);
    expect(quoteRule).toMatch(/-webkit-line-clamp:\s*4\s*;/);
    expect(quoteRule).toMatch(/overflow:\s*hidden\s*;/);
    expect(quoteRule).not.toMatch(/max-height:\s*150px/);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
