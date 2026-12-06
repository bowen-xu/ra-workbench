// @vitest-environment happy-dom
import {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {NoteEmbedDescription, NoteEmbedDisplay, NoteEmbedProvider, NoteEmbedReference} from "@research-assistant/workbench-sdk/domain-capabilities";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../runtime/appRuntime";
import {provideCapabilityService} from "../../runtime/plugins/capabilityServices";
import {EmbedBlock} from "./EmbedBlock";
import {requestNoteEmbedRefresh} from "./noteEmbedRefresh";

const notifications = vi.hoisted(() => ({error: vi.fn()}));
vi.mock("../../services/notifications", () => ({notify: notifications}));

let previous: AppRuntime, host: HTMLDivElement, root: Root, mounted = false;
let createObjectURL: ReturnType<typeof vi.fn>, revokeObjectURL: ReturnType<typeof vi.fn>;
const originalUrls = {createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL};
beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  selectAppRuntime({mode: "browser", storage: getAppRuntime().storage, gateways: {}, dispose() {}});
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  createObjectURL = vi.fn((_value: Blob | MediaSource) => "blob:picture");
  revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  notifications.error.mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host); mounted = true;
});
afterEach(async () => {
  await unmount();
  host.remove();
  selectAppRuntime(previous);
  URL.createObjectURL = originalUrls.createObjectURL;
  URL.revokeObjectURL = originalUrls.revokeObjectURL;
  vi.unstubAllGlobals();
});
const unmount = async (): Promise<void> => { if (mounted) { mounted = false; await act(async () => root.unmount()); } };
// The sources, then the description, each arrive in a later turn.
const settle = async (): Promise<void> => {
  await act(async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); });
};
const provide = (service: Partial<NoteEmbedProvider>) =>
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined, service, available: () => true});
const kinds = async () => [{kind: "diagram", title: "图稿"}];
const available = (patch: Partial<NoteEmbedDescription> = {}): NoteEmbedDescription =>
  ({targetId: "d-1", state: "available", title: "架构草图", summary: "首页流程", detail: "更新于 2026-12-05", ...patch});
const picture = (): Blob => new Blob(["webp"], {type: "image/webp"});
// The provider chooses to show the content itself as a picture.
const whole = (image = picture()): NoteEmbedDisplay => ({form: "preview", image, width: 1600, height: 900});
type Props = Parameters<typeof EmbedBlock>[0];
const mount = async (props: Partial<Props> = {}): Promise<void> => {
  await act(async () => root.render(<EmbedBlock kind="diagram" targetId="d-1" labelSnapshot="保存时的标题" {...props}/>));
  await settle();
};
const card = (): HTMLElement => host.querySelector<HTMLElement>(".note-embed")!;
const text = (selector: string): string | null | undefined => card().querySelector(selector)?.textContent;
const frame = (): HTMLElement => host.querySelector<HTMLElement>(".note-image-resizable")!;
const handles = (): HTMLElement[] => Array.from(host.querySelectorAll<HTMLElement>(".note-image-resize-handle"));

it("shows only the picture the provider gave, and opens it from the block", async () => {
  const image = picture(), open = vi.fn(async (_reference: NoteEmbedReference) => undefined);
  provide({kinds, describe: async () => [available({display: whole(image)})], open});
  await mount();
  expect(card().tagName).toBe("BUTTON");
  expect(card().getAttribute("aria-label")).toBe("打开图稿：架构草图");
  expect(card().classList.contains("note-embed--preview")).toBe(true);
  const figure = card().querySelector<HTMLElement>(".note-embed-figure")!;
  // The picture keeps the proportions it was given while it loads.
  expect(figure.style.aspectRatio).toBe("1600 / 900");
  expect(card().style.maxWidth).toBe("min(var(--note-embed-width), 1600px)");
  expect(figure.querySelector("img")?.getAttribute("src")).toBe("blob:picture");
  expect(card().querySelector(".note-embed-picture")).toBeNull();
  // The picture is the whole block: its name and status are not shown beside it.
  expect(card().querySelector(".note-embed-text")).toBeNull();
  expect(card().textContent).toBe("");
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(image);
  expect(handles()).toHaveLength(0);
  // Enter, and whatever a reader uses to activate it, arrive as a click without pointer detail.
  await act(async () => (card() as HTMLButtonElement).click());
  expect(open).toHaveBeenCalledExactlyOnceWith({kind: "diagram", targetId: "d-1"});
});

it("opens on a double click, and on no single one", async () => {
  const open = vi.fn(async (_reference: NoteEmbedReference) => undefined);
  provide({kinds, describe: async () => [available({display: whole()})], open});
  await mount();
  const button = card() as HTMLButtonElement;
  const pointer = (type: string, detail: number) => act(async () => { button.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, detail})); });
  await pointer("click", 1);
  await pointer("click", 2);
  expect(open).not.toHaveBeenCalled();
  await pointer("dblclick", 2);
  expect(open).toHaveBeenCalledExactlyOnceWith({kind: "diagram", targetId: "d-1"});
});

it("narrows a picture the provider lets be resized, with the handles of an image", async () => {
  const onScaleChange = vi.fn();
  const resize = {blockId: "block-1", editor: {domElement: undefined, isEditable: true}, onScaleChange};
  let end = (): void => undefined;
  try {
    end = provide({kinds, describe: async () => [available({display: {...whole(), resizable: true}})]});
    await mount({resize});
    expect(handles().map(handle => handle.getAttribute("aria-label"))).toEqual(["调整图稿宽度（左侧）", "调整图稿宽度（右侧）"]);
    // Nothing was saved: the picture is as wide as the block, 680 of its 1600 pixels.
    expect(frame().style.width).toBe("680px");
    expect(card().style.maxWidth).toBe("min(var(--note-embed-width), 1600px)");
    // The handles step the width the way an image's do, and only the owner keeps it.
    act(() => handles()[1]!.dispatchEvent(new KeyboardEvent("keydown", {key: "ArrowLeft", bubbles: true})));
    expect(onScaleChange).toHaveBeenCalledExactlyOnceWith(95);
    // A width the note kept narrows it from its full width.
    await mount({resize, previewScale: 55});
    expect(frame().style.width).toBe("374px");
    // A provider that does not let it be resized shows the full picture, whatever was kept.
    await act(async () => { end(); end = provide({kinds, describe: async () => [available({display: whole()})]}); });
    await mount({resize, previewScale: 55}); await settle();
    expect(frame()).toBeNull();
    expect(handles()).toHaveLength(0);
    expect(card().classList.contains("note-embed--preview")).toBe(true);
    expect(onScaleChange).toHaveBeenCalledTimes(1);
  } finally { end(); }
});

it("narrows a small picture with the block around it", async () => {
  provide({kinds, describe: async () => [available({display: {form: "preview", image: picture(), width: 320, height: 200}})]});
  await mount();
  expect(card().style.maxWidth).toBe("min(var(--note-embed-width), 320px)");
  expect(card().querySelector<HTMLElement>(".note-embed-figure")!.style.aspectRatio).toBe("320 / 200");
});

it("shows a small picture beside the name when the provider chooses a card", async () => {
  const image = picture();
  provide({kinds, describe: async () => [available({display: {form: "card", thumbnail: image}})]});
  await mount();
  expect(card().classList.contains("note-embed--preview")).toBe(false);
  expect(card().querySelector(".note-embed-figure")).toBeNull();
  expect(card().querySelector(".note-embed-picture img")?.getAttribute("src")).toBe("blob:picture");
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(image);
  expect(text(".note-embed-title")).toBe("架构草图");
});

it("draws a card for a display that is not well formed or of a form it does not know", async () => {
  const displays: NoteEmbedDisplay[] = [
    {form: "hologram"} as unknown as NoteEmbedDisplay,
    {form: "preview", image: "not a picture", width: 1600, height: 900} as unknown as NoteEmbedDisplay,
    {form: "preview", image: picture(), width: 0, height: 900} as unknown as NoteEmbedDisplay,
    {form: "preview", image: picture(), width: Number.NaN, height: 900} as unknown as NoteEmbedDisplay,
  ];
  let end = (): void => undefined;
  try {
  for (const [index, display] of displays.entries()) {
    // The next provider replaces the last one, and the block reads it again.
    await act(async () => { end(); end = provide({kinds, describe: async () => [available({display})]}); });
    await mount(); await settle(); await settle();
    expect(card().classList.contains("note-embed--preview"), JSON.stringify(displays[index])).toBe(false);
    expect(card().querySelector("img")).toBeNull();
    expect(text(".note-embed-title")).toBe("架构草图");
    expect(text(".note-embed-meta")).toBe("图稿 · 更新于 2026-12-05");
  }
  expect(createObjectURL).not.toHaveBeenCalled();
  } finally { end(); }
});

it("falls back to the stored label for parts the provider leaves out", async () => {
  provide({kinds, describe: async () => [{targetId: "d-1", state: "available"}]});
  await mount();
  expect(text(".note-embed-title")).toBe("保存时的标题");
  expect(card().querySelector(".note-embed-summary")).toBeNull();
  expect(text(".note-embed-meta")).toBe("图稿");
  expect(card().querySelector("img")).toBeNull();
});

it("keeps the stored label when the content is gone, and offers nothing to open", async () => {
  const describe = vi.fn(async () => [{targetId: "d-1", state: "missing"}]);
  provide({kinds, describe, open: async () => undefined});
  await mount();
  expect(describe).toHaveBeenCalledExactlyOnceWith("diagram", ["d-1"]);
  expect(card().tagName).toBe("DIV");
  expect(card().getAttribute("role")).toBe("group");
  expect(card().classList.contains("note-embed--static")).toBe(true);
  expect(text(".note-embed-title")).toBe("保存时的标题");
  expect(text(".note-embed-meta")).toBe("图稿已删除或不存在");
});

it("stays in the document with its stored label while no plugin serves its kind", async () => {
  await mount();
  expect(card().tagName).toBe("DIV");
  expect(card().classList.contains("note-embed--unavailable")).toBe(true);
  expect(text(".note-embed-title")).toBe("保存时的标题");
  expect(text(".note-embed-meta")).toBe("提供该嵌入内容的插件未启用，引用已保留");
  expect(card().getAttribute("data-embed-kind")).toBe("diagram");
  expect(card().getAttribute("data-target-id")).toBe("d-1");
});

it("shows why the content could not be read, and still lets it be opened", async () => {
  const open = vi.fn(async () => { throw new Error("diagram_not_found：图稿不存在或已删除。"); });
  provide({kinds, describe: async () => { throw new Error("plugin_transport_closed：连接已关闭"); }, open});
  await mount();
  expect(card().querySelector('[role="alert"]')?.textContent).toBe("读取失败：plugin_transport_closed：连接已关闭");
  expect(card().tagName).toBe("BUTTON");
  await act(async () => (card() as HTMLButtonElement).click());
  expect(notifications.error).toHaveBeenCalledExactlyOnceWith("note_embed_open_failed：无法打开图稿：diagram_not_found：图稿不存在或已删除。");
});

it("reads the card again when the provider reports a change, and stops after unmount", async () => {
  let title = "架构草图";
  let report: (() => void) | undefined;
  const end = vi.fn();
  const subscribe = vi.fn((listener: () => void) => { report = listener; return end; });
  const describe = vi.fn(async () => [available({title, display: whole()})]);
  provide({kinds, describe, subscribe, open: async () => undefined});
  await mount();
  // A picture has no visible name; the one it is opened by follows the provider.
  expect(card().getAttribute("aria-label")).toBe("打开图稿：架构草图");
  title = "改名之后";
  await act(async () => { report!(); });
  await settle();
  expect(describe).toHaveBeenCalledTimes(2);
  expect(card().getAttribute("aria-label")).toBe("打开图稿：改名之后");
  // The picture of the earlier read is released once it is replaced.
  expect(revokeObjectURL).toHaveBeenCalledOnce();
  expect(createObjectURL).toHaveBeenCalledTimes(2);
  await unmount();
  expect(end).toHaveBeenCalledOnce();
  expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  expect(host.querySelector(".note-embed")).toBeNull();
});

it("reads its content again when a reference notice names this block, and for no other", async () => {
  let shown: NoteEmbedDescription[] = [available({title: "架构草图", display: whole()})];
  const describe = vi.fn(async () => shown);
  provide({kinds, describe, open: async () => undefined});
  const resize = {blockId: "block-1", editor: {domElement: undefined, isEditable: true}, onScaleChange: vi.fn()};
  await mount({resize});
  expect(card().getAttribute("aria-label")).toBe("打开图稿：架构草图");
  shown = [available({title: "改名之后", display: whole()})];
  // Another place in the note, another diagram, or another kind is not this block.
  act(() => requestNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "block-2"}));
  act(() => requestNoteEmbedRefresh({kind: "diagram", targetId: "d-2", placementId: "block-1"}));
  act(() => requestNoteEmbedRefresh({kind: "chart", targetId: "d-1", placementId: "block-1"}));
  await settle();
  expect(describe).toHaveBeenCalledOnce();
  act(() => requestNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "block-1"}));
  await settle();
  expect(describe).toHaveBeenCalledTimes(2);
  expect(card().getAttribute("aria-label")).toBe("打开图稿：改名之后");
  // A block that is not showing any more is not asked.
  await unmount();
  act(() => requestNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "block-1"}));
  await settle();
  expect(describe).toHaveBeenCalledTimes(2);
});

it("reads a card again when a reference notice names its block", async () => {
  let shown: NoteEmbedDescription[] = [available({title: "只有卡片"})];
  const describe = vi.fn(async () => shown);
  provide({kinds, describe, open: async () => undefined});
  await mount({resize: {blockId: "block-1", editor: {domElement: undefined, isEditable: true}, onScaleChange: vi.fn()}});
  expect(text(".note-embed-title")).toBe("只有卡片");
  shown = [available({title: "卡片改了名"})];
  act(() => requestNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "block-1"}));
  await settle();
  expect(describe).toHaveBeenCalledTimes(2);
  expect(text(".note-embed-title")).toBe("卡片改了名");
});

it("asks for nothing while no content is chosen", async () => {
  const describe = vi.fn(async () => [available()]);
  provide({kinds, describe});
  await mount({targetId: ""});
  expect(describe).not.toHaveBeenCalled();
  expect(card().tagName).toBe("DIV");
  expect(text(".note-embed-title")).toBe("保存时的标题");
  expect(text(".note-embed-meta")).toBe("尚未选择图稿");
});
