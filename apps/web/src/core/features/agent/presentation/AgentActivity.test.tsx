/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentActivityGroup } from "./AgentActivity";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("shimmers only the pending group label and retains every path for selection and copy", async () => {
 const container=document.createElement('div');document.body.append(container);const root=createRoot(container);
 try {
  await act(async()=>root.render(<AgentActivityGroup items={[{type:'tool-call',name:'research_apply_patch',streaming:true,content:'{}'}]}/>));
  const label=container.querySelector('.tool-history-row .agent-activity-title')!;
  expect(label.getAttribute('data-shimmer-active')).toBe('true');
  expect(container.querySelector('.agent-activity-group > summary > .agent-activity-status')).toBeNull();
  expect(container.querySelector('.tool-history-kind')?.getAttribute('data-shimmer-active')).toBeNull();
  expect(container.querySelector('.agent-activity-group-body [data-shimmer-active]')).toBeNull();
  const paths=['sections/a-very-long-introduction.tex','sections/methods.tex','figures/results.tex'];
  await act(async()=>root.render(<AgentActivityGroup items={[
   {type:'tool-call',name:'research_apply_patch',streaming:false,content:'{}'},
   {type:'tool-result',name:'research_apply_patch',streaming:false,content:JSON.stringify({changes:paths.map(path=>({path}))})},
  ]}/>));
  expect(label.getAttribute('data-shimmer-active')).toBe('false');
  expect(container.querySelector('.agent-activity-group > summary > .agent-activity-status')).toBeNull();
  expect(label.textContent).toContain("已运行 research_apply_patch");
  expect(container.querySelector("[data-agent-activity-group]")).toBeNull();
  const payload=container.querySelector('[aria-label="调用结果"]')!;
  for(const path of paths)expect(payload.textContent).toContain(path);
  const range=document.createRange();range.selectNodeContents(payload);expect(range.toString()).toContain(paths[2]);
 }finally{await act(async()=>root.unmount());container.remove();}
});

it("reveals all parallel running tools when expanding an in-flight activity group", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const paths = [
    "source://project/unit-stage-e01.json",
    "source://project/unit-stage-e02.json",
    "source://project/unit-stage-e03.json",
  ];
  try {
    await act(async () => root.render(<AgentActivityGroup items={paths.map((path, index) => ({
      callId: `call-${index + 1}`,
      type: "tool-call",
      name: "research_read_file",
      streaming: true,
      content: JSON.stringify({ path }),
    }))} />));

    const details = container.querySelector<HTMLDetailsElement>("[data-agent-activity-group]")!;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    const summary = details.querySelector<HTMLElement>(":scope > summary")!;
    expect(summary.textContent).toContain("另有 2 项运行中");
    expect(summary.querySelector(".agent-activity-title")?.getAttribute("data-shimmer-active")).toBe("true");

    await act(async () => summary.click());
    expect(details.open).toBe(true);

    const bodyRows = [...container.querySelectorAll<HTMLElement>(".agent-activity-group-body .tool-history-row")];
    expect(bodyRows).toHaveLength(3);
    for (const [index, path] of paths.entries()) {
      expect(bodyRows[index]?.dataset.toolStatus).toBe("running");
      expect(bodyRows[index]?.textContent).toContain(path);
    }

    // Mixed state: 1 completed + 2 still running should display all 3 rows with accurate status and shimmer.
    await act(async () => root.render(<AgentActivityGroup items={[
      {
        callId: "call-1",
        type: "tool-call",
        name: "research_read_file",
        streaming: false,
        content: JSON.stringify({ path: paths[0] }),
      },
      {
        callId: "call-1",
        type: "tool-result",
        name: "research_read_file",
        streaming: false,
        content: JSON.stringify({ path: paths[0], name: "unit-stage-e01.json", text: "{}", startChar: 0, nextChar: null }),
      },
      {
        callId: "call-2",
        type: "tool-call",
        name: "research_read_file",
        streaming: true,
        content: JSON.stringify({ path: paths[1] }),
      },
      {
        callId: "call-3",
        type: "tool-call",
        name: "research_read_file",
        streaming: true,
        content: JSON.stringify({ path: paths[2] }),
      },
    ]} />));

    expect(details.open).toBe(true);
    expect(summary.textContent).toContain("另有 1 项运行中");
    const mixedRows = [...container.querySelectorAll<HTMLElement>(".agent-activity-group-body .tool-history-row")];
    expect(mixedRows).toHaveLength(3);
    expect(mixedRows[0]?.dataset.toolStatus).toBe("success");
    expect(mixedRows[0]?.querySelector(".agent-activity-title")?.getAttribute("data-shimmer-active")).toBe("false");
    expect(mixedRows[0]?.textContent).toContain("unit-stage-e01.json");
    expect(mixedRows[1]?.dataset.toolStatus).toBe("running");
    expect(mixedRows[1]?.querySelector(".agent-activity-title")?.getAttribute("data-shimmer-active")).toBe("true");
    expect(mixedRows[1]?.textContent).toContain(paths[1]);
    expect(mixedRows[2]?.dataset.toolStatus).toBe("running");
    expect(mixedRows[2]?.querySelector(".agent-activity-title")?.getAttribute("data-shimmer-active")).toBe("true");
    expect(mixedRows[2]?.textContent).toContain(paths[2]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not attach ResizeObservers while a multi-call activity group is collapsed", async () => {
  let activeObservers = 0;
  const OriginalResizeObserver = globalThis.ResizeObserver;
  vi.stubGlobal("ResizeObserver", class {
    private connected = false;
    observe() {
      if (!this.connected) {
        this.connected = true;
        activeObservers++;
      }
    }
    disconnect() {
      if (this.connected) {
        this.connected = false;
        activeObservers--;
      }
    }
  });
  const container = document.createElement("div");
  container.className = "agent-messages";
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<AgentActivityGroup items={[
      { callId: "c1", type: "tool-call", name: "research_read_file", content: '{"path":"a.md"}' },
      { callId: "c1", type: "tool-result", name: "research_read_file", content: '{"path":"a.md","text":"a"}' },
      { callId: "c2", type: "tool-call", name: "research_read_file", content: '{"path":"b.md"}' },
      { callId: "c2", type: "tool-result", name: "research_read_file", content: '{"path":"b.md","text":"b"}' },
    ]} />));
    expect(activeObservers).toBe(0);
    const details = container.querySelector<HTMLDetailsElement>("[data-agent-activity-group]")!;
    await act(async () => details.querySelector<HTMLElement>(":scope > summary")!.click());
    expect(details.open).toBe(true);
    expect(activeObservers).toBeGreaterThan(0);
    await act(async () => details.querySelector<HTMLElement>(":scope > summary")!.click());
    expect(details.open).toBe(false);
    expect(activeObservers).toBe(0);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
  }
});
