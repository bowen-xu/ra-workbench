// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { agentDraftFromInput, agentDraftInput, type AgentEvidenceInput } from "@research-assistant/core/agent";
import { parseSourceLink } from "@research-assistant/core/source";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextSelectionAskAi } from "./TextSelectionAskAi";
import { notify } from "../../services/notifications";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sendMock = vi.fn().mockResolvedValue(undefined);
const source = "source://writings/6f1a2c34-5b6d-4e7f-8a9b-0c1d2e3f4a5b/draft.md";

vi.mock("../../features/agent/AgentCanvasShell", () => ({
  useAgentCanvasMessage: () => sendMock,
}));
vi.mock("../../services/notifications", async (original) => ({
  ...(await original<typeof import("../../services/notifications")>()),
  notify: {...(await original<typeof import("../../services/notifications")>()).notify, error: vi.fn(), info: vi.fn()},
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let editorHost: HTMLDivElement | null = null;
let editorView: EditorView | null = null;

function mountView(doc: string, from: number, to: number): EditorView {
  editorHost = document.createElement("div");
  document.body.appendChild(editorHost);
  editorView = new EditorView({
    parent: editorHost,
    state: EditorState.create({ doc, selection: { anchor: from, head: to } }),
  });
  editorView.coordsAtPos = () => ({ left: 40, top: 60, right: 120, bottom: 80 });
  return editorView;
}

/** The chat draft validates the whole draft before storing anything. */
const validatingSend = vi.fn(async (_text: string, _resources: unknown, options?: { evidence?: readonly AgentEvidenceInput[] }) => {
  agentDraftFromInput("", agentDraftInput({ text: "", bindings: [], evidence: options?.evidence ?? [] }));
});

async function ask(props: Omit<React.ComponentProps<typeof TextSelectionAskAi>, "editorRef" | "selection">, doc: string, from: number, to: number, comment: string) {
  const view = mountView(doc, from, to);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(<TextSelectionAskAi editorRef={{ current: view }} selection={{ from, to }} {...props} />);
  });
  expect(document.querySelector('.text-selection-ask-ai-popover [role="toolbar"].workbench-selection-toolbar')).not.toBeNull();
  act(() => { document.querySelector<HTMLButtonElement>('button[aria-label="问AI"]')!.click(); });
  const textarea = document.querySelector<HTMLTextAreaElement>(".annotation-comment-popover textarea");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, comment);
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { document.querySelector<HTMLButtonElement>('.annotation-comment-popover button[aria-label="添加批注"]')!.click(); });
}

describe("TextSelectionAskAi", () => {
  beforeEach(() => { sendMock.mockReset(); sendMock.mockResolvedValue(undefined); });
  afterEach(() => {
    act(() => { root?.unmount(); });
    root = null;
    container?.remove();
    container = null;
    editorView?.destroy();
    editorView = null;
    editorHost?.remove();
    editorHost = null;
    sendMock.mockClear();
  });

  it("cites a selection by the document's source address and line range, which the chat draft accepts", async () => {
    sendMock.mockImplementation(validatingSend);
    await ask({ documentPath: "draft.md", documentSource: source }, "第一行标题\n第二行关键结论\n第三行", 6, 13, "把这一句改得更通俗");

    expect(sendMock).toHaveBeenCalledTimes(1);
    const evidence = sendMock.mock.calls[0]![2].evidence as readonly AgentEvidenceInput[];
    expect(evidence).toEqual([
      { type: "annotation", title: "draft.md", text: "第二行关键结论", comment: "把这一句改得更通俗", source: `${source}:#line{2-1:2-7}` },
    ]);
    // The same address the writing editor navigates: one-based rows, code-point columns, inclusive end.
    expect(parseSourceLink(evidence[0]!.source!)).toMatchObject({ path: ["writings", "6f1a2c34-5b6d-4e7f-8a9b-0c1d2e3f4a5b", "draft.md"],
      locator: { kind: "line", range: { startLine: 2, startColumn: 1, endLine: 2, endColumn: 7 } } });
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it("counts columns in code points across lines and leaves a trailing line break out of the citation", async () => {
    // The emoji is one column and two UTF-16 units.
    await ask({ documentPath: "draft.md", documentSource: source }, "😀首行\n第二行\n\n末行", 2, 9, "看看");
    const evidence = sendMock.mock.calls[0]![2].evidence as readonly AgentEvidenceInput[];
    expect(evidence[0]).toMatchObject({ text: "首行\n第二行\n", source: `${source}:#line{1-2:2-3}` });
  });

  it("quotes the text without a source when the document has no source address", async () => {
    sendMock.mockImplementation(validatingSend);
    await ask({ documentPath: "prompts/prompt-popular-science.md" }, "第一行标题\n第二行关键结论\n第三行", 6, 13, "把这一句改得更通俗");
    const evidence = sendMock.mock.calls[0]![2].evidence as readonly AgentEvidenceInput[];
    expect(evidence).toEqual([{ type: "annotation", title: "prompt-popular-science.md", text: "第二行关键结论", comment: "把这一句改得更通俗" }]);
    expect(Object.hasOwn(evidence[0]!, "source")).toBe(false);
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it("ignores an invalid document address instead of citing it", async () => {
    sendMock.mockImplementation(validatingSend);
    await ask({ documentPath: "draft.md", documentSource: "drafts/draft.md" }, "第一行\n第二行", 0, 3, "看看");
    expect(Object.hasOwn((sendMock.mock.calls[0]![2].evidence as readonly AgentEvidenceInput[])[0]!, "source")).toBe(false);
    expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
  });

  it("notifies once and still closes when the chat draft refuses the capture", async () => {
    sendMock.mockImplementation(validatingSend);
    // A comment beyond the evidence limit is refused by the same validator as a malformed address.
    await ask({ documentPath: "draft.md", documentSource: source }, "第一行标题\n第二行关键结论\n第三行", 6, 13, "评".repeat(70_000));
    expect(vi.mocked(notify.error)).toHaveBeenCalledExactlyOnceWith("批注内容无效或过大");
    expect(document.querySelector(".annotation-comment-popover textarea")).not.toBeNull();

    // Leaving again must close the editor instead of repeating the failed capture.
    for (let attempt = 0; attempt < 3; attempt++) {
      await act(async () => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })); });
    }
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(vi.mocked(notify.error)).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".annotation-comment-popover textarea")).toBeNull();
    expect(document.querySelector('button[aria-label="问AI"]')).not.toBeNull();
  });
});
