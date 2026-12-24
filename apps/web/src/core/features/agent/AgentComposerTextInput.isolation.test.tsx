// @vitest-environment happy-dom
import {act, useLayoutEffect, useRef, useState, useSyncExternalStore} from "react";
import {createRoot} from "react-dom/client";
import {EditorView} from "@codemirror/view";
import {afterEach, expect, it, vi} from "vitest";
import type {AgentInputDraft} from "@research-assistant/core/agent";
import {AgentComposerTextInput, type AgentComposerInputHandle} from "./AgentComposerTextInput";
import {AgentMarkdown} from "./AgentMarkdown";
import {MarkdownRenderScope} from "./markdown/MarkdownRenderScope";
import type {MarkdownWorkerPort} from "./markdown/MarkdownRenderQueue";
const workers = vi.hoisted(() => [] as MarkdownWorkerPort[]);
vi.mock("./markdown/createMarkdownWorker", () => ({createMarkdownWorker: () => {
  const port: MarkdownWorkerPort = {onmessage: null, onerror: null, onmessageerror: null,
    postMessage: vi.fn(), terminate: vi.fn()};
  workers.push(port); return port;
}}));
afterEach(() => {workers.length = 0; vi.unstubAllGlobals();});
it("keeps typing, composition, selection and the latest host callbacks independent of a busy output worker", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), changed = vi.fn();
  function Harness({output, version}: {output: string; version: number}) {
    const [text, setText] = useState("");
    const input = useRef<AgentComposerInputHandle>(null);
    return <><MarkdownRenderScope><AgentMarkdown value={output} streaming/></MarkdownRenderScope>
      <AgentComposerTextInput inputRef={input} aria-label="输入" draft={{text, bindings: []}}
        onChange={value => {changed(version, value); setText(value);}} onDraftChange={draft => setText(draft.text)}
        onCaretChange={() => undefined} onKeyDown={() => undefined}/></>;
  }
  try {
    await act(async () => root.render(<Harness output="长回复" version={1}/>));
    const input = host.querySelector("textarea")!;
    input.focus(); input.dispatchEvent(new CompositionEvent("compositionstart", {bubbles: true}));
    function type(value: string): void {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", {bubbles: true}));
    }
    await act(async () => type("zhong"));
    input.setSelectionRange(2, 4);
    // No Worker reply is delivered: output is genuinely pending throughout.
    for (let i = 2; i <= 20; i++) await act(async () => root.render(<Harness output={`长回复${i}`} version={i}/>));
    expect(host.querySelector("textarea")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4]);
    expect(input.value).toBe("zhong");
    await act(async () => {
      type("中文"); input.dispatchEvent(new CompositionEvent("compositionend", {bubbles: true, data: "中文"}));
    });
    expect(input.value).toBe("中文");
    expect(changed.mock.lastCall).toEqual([20, "中文"]);
    expect(workers).toHaveLength(1);
    expect(workers[0]!.postMessage).toHaveBeenCalledOnce();
  } finally {await act(async () => root.unmount()); host.remove();}
  expect(workers[0]!.terminate).toHaveBeenCalledOnce();
});

it("does not echo programmatic prop sync back to onDraftChange and stays stable across sibling store updates after @ mention", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const onDraftChangeSpy = vi.fn();
  const paperMention = {
    type: "mention" as const,
    name: "Roadmap Paper",
    target: {
      kind: "file" as const,
      sourceId: 'context:{"kind":"paper","resourceId":"11111111-1111-4111-8111-111111111111","attachmentId":"22222222-2222-4222-8222-222222222222","pageIndex":null}',
      resourceId: "11111111-1111-4111-8111-111111111111",
    },
  };
  const initialMentionDraft: AgentInputDraft = {
    text: "@Roadmap Paper ",
    bindings: [{ startUtf16: 0, endUtf16: 14, input: paperMention }],
  };

  // Mimics IndependentAgentSessionController -> SessionPanelPropsStore -> PersistentIndependentAgentPanel
  // where prop publishing lags by one layout effect when a sibling controller re-renders.
  const listeners = new Set<() => void>();
  let published: AgentInputDraft = { text: "@", bindings: [] };
  const publish = (next: AgentInputDraft) => {
    published = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };

  let triggerInsert!: () => void;
  function Controller({ onReady }: { readonly onReady: (fn: () => void) => void }) {
    const [draft, setDraft] = useState<AgentInputDraft>({ text: "@", bindings: [] });
    onReady(() => setDraft(initialMentionDraft));
    useLayoutEffect(() => {
      publish(draft);
    });
    return null;
  }

  function Panel() {
    const draft = useSyncExternalStore(subscribe, () => published, () => published);
    const [localDraft, setLocalDraft] = useState<AgentInputDraft | null>(null);
    const input = useRef<AgentComposerInputHandle>(null);
    const effective = localDraft ?? draft;
    return <AgentComposerTextInput
      inputRef={input}
      aria-label="输入"
      draft={effective}
      onChange={text => setLocalDraft({ ...effective, text })}
      onDraftChange={next => {
        onDraftChangeSpy(next);
        setLocalDraft(next);
      }}
      onCaretChange={() => undefined}
      onKeyDown={() => undefined}
    />;
  }

  try {
    await act(async () => root.render(<><Controller onReady={fn => { triggerInsert = fn; }} /><Panel /></>));
    // Inserting an @ mention switches textarea -> CodeMirror via prop sync; must not echo back to onDraftChange.
    await act(async () => triggerInsert());
    expect(onDraftChangeSpy).not.toHaveBeenCalled();

    const cmEl = host.querySelector(".cm-editor") as HTMLElement | null;
    expect(cmEl).not.toBeNull();
    const view = EditorView.findFromDOM(cmEl!)!;
    expect(view.state.doc.toString()).toBe("@Roadmap Paper ");

    // Typing a character after the @ mention triggers exactly one onDraftChange with zero oscillation.
    await act(async () => {
      const pos = view.state.doc.length;
      view.dispatch({ changes: { from: pos, to: pos, insert: "a" }, selection: { anchor: pos + 1 } });
    });
    expect(view.state.doc.toString()).toBe("@Roadmap Paper a");
    expect(onDraftChangeSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll(".agent-composer-reference")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
