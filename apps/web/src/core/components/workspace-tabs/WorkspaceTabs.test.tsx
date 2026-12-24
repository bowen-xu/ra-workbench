// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceTabBar, WorkspaceTabsProvider, usePublishWorkspaceTabs, type WorkspaceTab } from "./WorkspaceTabs";
import type { WorkspaceView } from "../../useWorkspaceNavigation";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); host?.remove(); });
function Group({ id, tabs, enabled = true }: { readonly id: string; readonly tabs: readonly WorkspaceTab[]; readonly enabled?: boolean }) {
  usePublishWorkspaceTabs(id, tabs, enabled); return null;
}
it("retains the same tab elements across sections and routes selection through the shell guard", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn(), pin = vi.fn(), close = vi.fn();
  const navigate = vi.fn((_: WorkspaceView, _destination: string | undefined, ready: () => void) => { ready(); return true; });
  const note: WorkspaceTab = { id: "notes:n", owner: "notes", title: "Note", destination: "n", presentation: "document", active: true, preview: true, select, pin, close };
  function Shell({ owner }: { readonly owner: WorkspaceView }) {
    return <WorkspaceTabsProvider><Group id="library" tabs={[{ id: "pdf:p", owner: "library", title: "Source", active: true, select }]} /><Group id="notes" tabs={[note]} /><WorkspaceTabBar owner={owner} textActive={false} navigate={navigate} /></WorkspaceTabsProvider>;
  }
  await act(async () => root!.render(<Shell owner="library" />));
  const noteButton = host.querySelector<HTMLButtonElement>('[data-tab-id="notes:n"] > button[role="tab"]')!;
  expect(host.querySelector('[aria-selected="true"]')?.textContent).toContain("Source");
  await act(async () => root!.render(<Shell owner="notes" />));
  expect(host.querySelector('[data-tab-id="notes:n"] > button[role="tab"]')).toBe(noteButton);
  expect(noteButton.getAttribute("aria-selected")).toBe("true");
  await act(async () => noteButton.click()); expect(navigate).toHaveBeenCalledWith("notes", "n", expect.any(Function), "document");
  expect(select).toHaveBeenCalledOnce();
  await act(async () => noteButton.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))); expect(pin).toHaveBeenCalledOnce();
  await act(async () => host!.querySelector<HTMLButtonElement>('[aria-label="关闭 Note"]')!.click()); expect(close).toHaveBeenCalledOnce();
  navigate.mockImplementation(() => false); select.mockClear();
  await act(async () => noteButton.click()); expect(select).not.toHaveBeenCalled();
});
it("an embedded disabled publisher cannot unregister the main notes group", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const tab: WorkspaceTab = { id: "notes:a", owner: "notes", title: "Kept note", active: true, select: vi.fn() };
  function Shell({ embedded }: { readonly embedded: boolean }) {
    return <WorkspaceTabsProvider><Group id="notes" tabs={[tab]} />{embedded && <Group id="notes" tabs={[]} enabled={false} />}<WorkspaceTabBar owner="notes" textActive={false} navigate={(_, __, ready) => { ready(); return true; }} /></WorkspaceTabsProvider>;
  }
  await act(async () => root!.render(<Shell embedded />));
  await act(async () => root!.render(<Shell embedded={false} />));
  expect(host.textContent).toContain("Kept note");
});
it("appends newly opened files at the global end even when their publisher precedes another workspace", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn();
  const tab = (id: string, owner: WorkspaceView): WorkspaceTab => ({ id, owner, title: id, active: false, select });
  function Shell({ extra, replace = false }: { extra: boolean; replace?: boolean }) { return <WorkspaceTabsProvider>
    <Group id="writing" tabs={[tab("a", "writing"), ...(extra ? [tab(replace ? "next" : "preview", "writing")] : [])]} />
    <Group id="notes" tabs={[tab("note", "notes")]} />
    <WorkspaceTabBar owner="writing" textActive={false} navigate={(_, __, ready) => { ready(); return true; }} /></WorkspaceTabsProvider>; }
  const order = () => [...host!.querySelectorAll("[data-tab-id]")].map(element => element.getAttribute("data-tab-id"));
  await act(async () => root!.render(<Shell extra={false} />)); expect(order()).toEqual(["a", "note"]);
  await act(async () => root!.render(<Shell extra />)); expect(order()).toEqual(["a", "note", "preview"]);
  await act(async () => root!.render(<Shell extra replace />)); expect(order()).toEqual(["a", "note", "next"]);
});
it("keeps one context home and renders PDF, code and pending state without a diamond",async()=>{
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  const select=vi.fn();
  function Shell({owner}:{owner:WorkspaceView}){return <WorkspaceTabsProvider><Group id="library" tabs={[{id:"library:home",owner:"library",title:"返回文献列表",home:true,active:false,select},{id:"source",owner:"library",title:"Source",icon:"pdf",active:false,select}]} /><Group id="notes" tabs={[{id:"notes:home",owner:"notes",title:"返回笔记首页",home:true,active:true,select}]} /><Group id="writing" tabs={[{id:"writing:home",owner:"writing",title:"返回写作项目列表",home:true,active:false,select},{id:"code",owner:"writing",title:"main.tex",icon:"code",active:true,pending:true,select}]} /><WorkspaceTabBar owner={owner} textActive={false} navigate={(_,__,ready)=>{ready();return true;}} /></WorkspaceTabsProvider>;}
  await act(async()=>root!.render(<Shell owner="notes"/>));
  expect(host.querySelectorAll('[data-home="true"]')).toHaveLength(1);
  expect(host.querySelector('[data-home="true"] button')?.getAttribute("aria-label")).toBe("返回笔记首页");
  expect(host.querySelector(".workspace-tab-pdf")?.textContent).toBe("PDF");
  expect(host.querySelector('[data-tab-id="code"] .lucide-file-code-corner')).not.toBeNull();
  expect(host.querySelector('[data-tab-id="code"]')?.getAttribute("data-pending")).toBe("true");
  expect(host.querySelector('[data-tab-id="code"] span.workspace-tab-pending--standalone[aria-label="待审变更"]')).not.toBeNull();
  await act(async()=>root!.render(<Shell owner="writing"/>));
  expect(host.querySelector('[data-home="true"] button')?.getAttribute("aria-label")).toBe("返回写作项目列表");
});

it("uses the research-context home while a document's original storage owner keeps the active tab", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn();
  await act(async () => root!.render(<WorkspaceTabsProvider>
    <Group id="library" tabs={[{id:"library:home", owner:"library", title:"返回文献列表", home:true, active:false, select}]} />
    <Group id="notes" tabs={[{id:"notes:home", owner:"notes", title:"返回笔记首页", home:true, active:false, select},
      {id:"notes:page", owner:"notes", title:"阅读批注", active:true, presentation:"document", select}]} />
    <WorkspaceTabBar owner="notes" homeOwner="library" textActive={false} navigate={(_owner, _destination, ready) => {ready(); return true;}} />
  </WorkspaceTabsProvider>));
  expect(host.querySelector('[data-home="true"] button')?.getAttribute('aria-label')).toBe("返回文献列表");
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("阅读批注");
});

it("isolates the fixed Home button from the horizontally scrollable file-tab strip and preserves keyboard navigation and Alt reordering", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn();
  const makeTabs = (activeId: string): readonly WorkspaceTab[] => [
    { id: "library:home", owner: "library", title: "返回文献列表", home: true, active: activeId === "library:home", select },
    { id: "pdf:a", owner: "library", title: "Kernel-Based A", icon: "pdf", active: activeId === "pdf:a", select },
    { id: "pdf:b", owner: "library", title: "Kernel-Based B", icon: "pdf", active: activeId === "pdf:b", select },
  ];
  function Shell({ activeId }: { readonly activeId: string }) {
    return <WorkspaceTabsProvider>
      <Group id="library" tabs={makeTabs(activeId)} />
      <WorkspaceTabBar owner="library" textActive={false} navigate={(_, __, ready) => { ready(); return true; }} />
    </WorkspaceTabsProvider>;
  }
  await act(async () => root!.render(<Shell activeId="pdf:a" />));
  const tablist = host.querySelector<HTMLElement>('[role="tablist"]')!;
  const homeTab = host.querySelector<HTMLElement>('[data-home="true"]')!;
  const strip = host.querySelector<HTMLElement>(".workspace-tabs-strip")!;
  const tabA = host.querySelector<HTMLElement>('[data-tab-id="pdf:a"]')!;
  const tabB = host.querySelector<HTMLElement>('[data-tab-id="pdf:b"]')!;
  expect(homeTab.parentElement).toBe(tablist);
  expect(strip.parentElement).toBe(tablist);
  expect(strip.contains(homeTab)).toBe(false);
  expect(strip.contains(tabA)).toBe(true);
  expect(strip.contains(tabB)).toBe(true);

  // Auto-scrolling reveals an offscreen active tab in the animation frame (never forcing synchronous reflow during commit).
  strip.scrollLeft = 120;
  const stripRectSpy = vi.spyOn(strip, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 0, 200, 30));
  const tabBRectSpy = vi.spyOn(tabB, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 0, 140, 26));
  const pendingFrames: FrameRequestCallback[] = [];
  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    pendingFrames.push(cb);
    return pendingFrames.length;
  });
  await act(async () => root!.render(<Shell activeId="pdf:b" />));
  expect(stripRectSpy).not.toHaveBeenCalled();
  expect(tabBRectSpy).not.toHaveBeenCalled();
  await act(async () => { pendingFrames.splice(0).forEach(cb => cb(16)); });
  expect(strip.scrollLeft).toBe(100);
  expect(tablist.scrollLeft).toBe(0);
  rafSpy.mockRestore();

  // Keyboard Alt+ArrowRight reorders file tabs without moving Home; ArrowLeft navigates back to Home.
  const buttonA = tabA.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => {
    buttonA.focus();
    buttonA.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true }));
  });
  expect([...tablist.querySelectorAll<HTMLElement>("[data-tab-id]")].map(el => el.dataset.tabId)).toEqual(["library:home", "pdf:b", "pdf:a"]);

  const homeButton = homeTab.querySelector<HTMLButtonElement>('[role="tab"]')!;
  await act(async () => {
    homeButton.focus();
    homeButton.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true }));
  });
  expect([...tablist.querySelectorAll<HTMLElement>("[data-tab-id]")].map(el => el.dataset.tabId)).toEqual(["library:home", "pdf:b", "pdf:a"]);
});

it("renders the unsaved dot inside the fixed close-button slot without altering the tab button contents", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn(), close = vi.fn();
  function Shell({ dirty }: { readonly dirty: boolean }) {
    return <WorkspaceTabsProvider>
      <Group id="notes" tabs={[
        { id: "notes:closable", owner: "notes", title: "Draft", active: true, dirty, select, close },
        { id: "notes:pinned", owner: "notes", title: "Pinned", active: false, dirty, select },
      ]} />
      <WorkspaceTabBar owner="notes" textActive={false} navigate={(_, __, ready) => { ready(); return true; }} />
    </WorkspaceTabsProvider>;
  }
  await act(async () => root!.render(<Shell dirty={false} />));
  const closableTab = host.querySelector<HTMLElement>('[data-tab-id="notes:closable"]')!;
  const tabButton = closableTab.querySelector<HTMLButtonElement>('button[role="tab"]')!;
  const cleanChildCount = tabButton.childNodes.length;
  expect(closableTab.dataset.dirty).toBeUndefined();
  expect(closableTab.querySelector('[aria-label="未保存"]')).toBeNull();

  await act(async () => root!.render(<Shell dirty={true} />));
  expect(closableTab.dataset.dirty).toBe("true");
  expect(tabButton.childNodes.length).toBe(cleanChildCount);
  expect(tabButton.textContent).toBe("Draft");
  expect(tabButton.querySelector('[aria-label="未保存"]')).toBeNull();
  expect(closableTab.querySelector('button.workspace-tab-close > span.workspace-tab-dirty[aria-label="未保存"]')).not.toBeNull();

  const pinnedTab = host.querySelector<HTMLElement>('[data-tab-id="notes:pinned"]')!;
  expect(pinnedTab.querySelector('button[role="tab"] [aria-label="未保存"]')).toBeNull();
  expect(pinnedTab.querySelector('span.workspace-tab-dirty--standalone[aria-label="未保存"]')).not.toBeNull();
});

it("shares the close-button indicator slot between dirty and pending, with dirty taking precedence", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn(), close = vi.fn();
  await act(async () => root!.render(<WorkspaceTabsProvider>
    <Group id="writing" tabs={[
      { id: "pending-only", owner: "writing", title: "main.tex", active: true, pending: true, select, close },
      { id: "both", owner: "writing", title: "draft.tex", active: false, dirty: true, pending: true, select, close },
    ]} />
    <WorkspaceTabBar owner="writing" textActive={false} navigate={(_o, _d, ready) => { ready(); return true; }} />
  </WorkspaceTabsProvider>));
  const pendingOnly = host.querySelector('[data-tab-id="pending-only"]')!;
  expect(pendingOnly.querySelector('button.workspace-tab-close > span.workspace-tab-pending[aria-label="待审变更"]')).not.toBeNull();
  expect(pendingOnly.querySelector(".workspace-tab-dirty")).toBeNull();
  const both = host.querySelector('[data-tab-id="both"]')!;
  expect(both.querySelector('button.workspace-tab-close > span.workspace-tab-dirty[aria-label="未保存"]')).not.toBeNull();
  expect(both.querySelector(".workspace-tab-pending")).toBeNull();
});

it("focuses keyboard-selected tabs with preventScroll and guards missing parentElement in rAF alignment", async () => {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const select = vi.fn();
  const pendingFrames: FrameRequestCallback[] = [];
  const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    pendingFrames.push(cb);
    return pendingFrames.length;
  });
  try {
    await act(async () => root!.render(<WorkspaceTabsProvider>
      <Group id="library" tabs={[
        { id: "pdf:a", owner: "library", title: "A", icon: "pdf", active: true, select },
        { id: "pdf:b", owner: "library", title: "B", icon: "pdf", active: false, select },
      ]} />
      <WorkspaceTabBar owner="library" textActive={false} navigate={(_, __, ready) => { ready(); return true; }} />
    </WorkspaceTabsProvider>));

    const buttonA = host.querySelector<HTMLButtonElement>('[data-tab-id="pdf:a"] > button[role="tab"]')!;
    const buttonB = host.querySelector<HTMLButtonElement>('[data-tab-id="pdf:b"] > button[role="tab"]')!;
    const focusSpy = vi.spyOn(buttonB, "focus");

    await act(async () => {
      buttonA.focus();
      buttonA.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(select).toHaveBeenCalledOnce();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });

    // Even if a button loses its parentElement before the rAF runs, alignment must not throw.
    Object.defineProperty(buttonA, "parentElement", { configurable: true, get: () => null });
    await act(async () => {
      expect(() => pendingFrames.splice(0).forEach(cb => cb(16))).not.toThrow();
    });
  } finally {
    rafSpy.mockRestore();
  }
});
