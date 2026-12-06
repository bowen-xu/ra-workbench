// @vitest-environment happy-dom
import {act, type ReactNode} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {NoteEmbedItem, NoteEmbedPage, NoteEmbedProvider} from "@research-assistant/workbench-sdk/domain-capabilities";
import {EmbedPickerDialog} from "./EmbedPickerDialog";
import type {NoteEmbedSource} from "./noteEmbeds";

vi.mock("../overlay/OverlayDialog", () => ({Dialog: ({children}: {children: ReactNode}) => <div>{children}</div>}));

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const item = (targetId: string, title = targetId): NoteEmbedItem => ({targetId, title});
const page = (items: readonly NoteEmbedItem[], nextCursor: string | null = null): NoteEmbedPage => ({items, nextCursor});
async function mount(service: {search: NoteEmbedProvider["search"]; create?: NoteEmbedProvider["create"]}, onSelect = vi.fn()) {
  const source: NoteEmbedSource = {kind: "diagram", title: "图稿", menu: undefined, pluginId: "diagram", provider: service as NoteEmbedProvider};
  await act(async () => root.render(<EmbedPickerDialog source={source} onSelect={onSelect} onClose={() => undefined}/>));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return onSelect;
}
const button = (label: string): HTMLButtonElement => {
  const found = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(candidate => candidate.textContent?.includes(label));
  if (!found) throw new Error(`Missing ${label}`);
  return found;
};
async function type(text: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", {bubbles: true}));
  });
}

it("lists the content of its kind and hands the chosen item to the host", async () => {
  const search = vi.fn(async (): Promise<NoteEmbedPage> => page([{...item("d-1", "架构草图"), detail: "更新于 2026-12-05"}, item("d-2", "实验流程")]));
  const onSelect = await mount({search});
  expect(search).toHaveBeenCalledExactlyOnceWith("diagram", {text: "", cursor: null, limit: 24});
  expect(host.textContent).toContain("更新于 2026-12-05");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  // A provider that cannot create content offers no way to.
  expect(host.textContent).not.toContain("新建图稿");
  await act(async () => button("实验流程").click());
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({targetId: "d-2", title: "实验流程"});
});

it("waits for typing to rest, then searches and follows its own cursor", async () => {
  const search = vi.fn<NoteEmbedProvider["search"]>()
    .mockResolvedValueOnce(page([item("全部一")], "all-next"))
    .mockResolvedValueOnce(page([item("实验一"), item("实验二")], "next"))
    .mockResolvedValueOnce(page([item("实验三")]));
  await mount({search});
  expect(search.mock.calls).toEqual([["diagram", {text: "", cursor: null, limit: 24}]]);
  await type("实验");
  await act(async () => { await vi.advanceTimersByTimeAsync(179); });
  expect(search).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(search.mock.calls[1]).toEqual(["diagram", {text: "实验", cursor: null, limit: 24}]);
  // A new search replaces the list instead of adding to it.
  expect(host.textContent).not.toContain("全部一");
  await act(async () => button("加载更多").click());
  expect(search.mock.calls[2]).toEqual(["diagram", {text: "实验", cursor: "next", limit: 24}]);
  expect(host.textContent).toContain("实验一");
  expect(host.textContent).toContain("实验三");
  expect(host.textContent).not.toContain("加载更多");
});

it("keeps a search failure actionable and retries it", async () => {
  const search = vi.fn<NoteEmbedProvider["search"]>()
    .mockRejectedValueOnce(new Error("diagram_cursor_invalid：图稿列表位置无效。"))
    .mockResolvedValueOnce(page([item("重试后")]));
  await mount({search});
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("diagram_cursor_invalid");
  expect(host.textContent).not.toContain("没有找到可插入的图稿");
  await act(async () => button("重试").click());
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(host.textContent).toContain("重试后");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("says when nothing matches, and creates content only on request", async () => {
  const search = vi.fn(async (): Promise<NoteEmbedPage> => page([]));
  const create = vi.fn(async (): Promise<NoteEmbedItem> => item("d-new", "未命名图稿"));
  const onSelect = await mount({search, create});
  expect(host.textContent).toContain("没有找到可插入的图稿");
  await act(async () => button("新建图稿").click());
  expect(create).toHaveBeenCalledExactlyOnceWith("diagram");
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({targetId: "d-new", title: "未命名图稿"});
});

it("reports a creation that failed and lets it be tried again", async () => {
  const search = vi.fn(async (): Promise<NoteEmbedPage> => page([]));
  const create = vi.fn<NonNullable<NoteEmbedProvider["create"]>>()
    .mockRejectedValueOnce(new Error("diagram_revision_conflict：已在别处更新"))
    .mockResolvedValueOnce(item("d-new", "未命名图稿"));
  const onSelect = await mount({search, create});
  await act(async () => button("新建图稿").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("diagram_revision_conflict");
  expect(onSelect).not.toHaveBeenCalled();
  await act(async () => button("新建图稿").click());
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({targetId: "d-new", title: "未命名图稿"});
});
