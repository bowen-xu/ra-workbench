// @vitest-environment happy-dom
// An embed block in a real editor: the content chosen in the picker becomes the
// block a note stores, and that block shows as the card the provider describes.
import {act, useState} from "react";
import {createRoot, type Root} from "react-dom/client";
import {BlockNoteEditor} from "@blocknote/core";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {notePageId} from "@research-assistant/core/notes";
import type {NoteEmbedProvider} from "@research-assistant/workbench-sdk/domain-capabilities";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../runtime/appRuntime";
import {provideCapabilityService} from "../../runtime/plugins/capabilityServices";
import {blockNoteToNoteDocument} from "../../features/notes/editor/blockNoteAdapter";
import {baseBlockEditorSchema} from "./baseSchema";
import {EmbedPickerDialog} from "./EmbedPickerDialog";
import {NoteEditorSurface} from "./NoteEditorSurface";
import {insertNoteEmbed, type NoteEmbedEditor} from "./noteEmbedCommands";
import type {NoteEmbedSource} from "./noteEmbeds";

let host: HTMLDivElement, root: Root, previous: AppRuntime;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  previous = getAppRuntime();
  selectAppRuntime({mode: "browser", storage: previous.storage, gateways: {}, dispose() {}});
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAppRuntime(previous); vi.unstubAllGlobals(); });

function createEditor(initialContent: readonly Record<string, unknown>[]) {
  return BlockNoteEditor.create({schema: baseBlockEditorSchema, initialContent}) as unknown as typeof baseBlockEditorSchema.BlockNoteEditor;
}
const provide = (service: Partial<NoteEmbedProvider>) =>
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined, service, available: () => true});
const stored = (editor: ReturnType<typeof createEditor>) => blockNoteToNoteDocument(notePageId("page-1"), editor.document).blocks;
const title = (targetId: string): string => ({ "d-1": "架构草图", "d-2": "实验流程" })[targetId] ?? targetId;

it("turns the content chosen in the picker into the block a note stores, and shows it as a card", async () => {
  const search = vi.fn(async () => ({items: [{targetId: "d-1", title: "架构草图"}, {targetId: "d-2", title: "实验流程"}], nextCursor: null}));
  const open = vi.fn(async () => undefined);
  const service = {kinds: async () => [{kind: "diagram", title: "图稿"}], search, open,
    describe: async (_kind: string, ids: readonly string[]) => ids.map(targetId => ({targetId, state: "available" as const, title: title(targetId), detail: "更新于 2026-12-05"}))};
  provide(service);
  const editor = createEditor([{type: "paragraph"}]);
  const source: NoteEmbedSource = {kind: "diagram", title: "图稿", menu: undefined, pluginId: "diagram", provider: service as NoteEmbedProvider};
  // `/` was typed in the empty first paragraph; the surface inserts there once content is chosen.
  const blockId = editor.getTextCursorPosition().block.id;
  function Harness(): React.JSX.Element {
    const [choosing, setChoosing] = useState(true);
    return <>
      <NoteEditorSurface editor={editor} onChange={() => undefined}/>
      {choosing && <EmbedPickerDialog source={source} onClose={() => setChoosing(false)}
        onSelect={item => { setChoosing(false); insertNoteEmbed(editor as unknown as NoteEmbedEditor, source, item, blockId); }}/>}
    </>;
  }
  await act(async () => root.render(<Harness/>));
  // The shared dialog renders in the overlay layer, outside the editor.
  await vi.waitFor(() => expect(document.querySelectorAll(".note-embed-picker-item").length).toBe(2));
  const choice = Array.from(document.querySelectorAll<HTMLButtonElement>(".note-embed-picker-item")).find(button => button.textContent?.includes("实验流程"))!;
  await act(async () => choice.click());
  expect(document.querySelector(".note-embed-picker")).toBeNull();
  expect(stored(editor)).toEqual([expect.objectContaining({id: blockId, type: "embed", props: {},
    content: {kind: "embed", embedKind: "diagram", targetId: "d-2", labelSnapshot: "实验流程"}})]);
  await vi.waitFor(() => expect(host.querySelector("button.note-embed")).not.toBeNull());
  const card = host.querySelector<HTMLButtonElement>("button.note-embed")!;
  expect(card.getAttribute("aria-label")).toBe("打开图稿：实验流程");
  expect(host.querySelector(".note-embed-meta")?.textContent).toBe("图稿 · 更新于 2026-12-05");
  await act(async () => card.click());
  expect(open).toHaveBeenCalledExactlyOnceWith({kind: "diagram", targetId: "d-2"});
});

it("keeps an embed block of a kind no plugin serves, with the label the note stored", async () => {
  const editor = createEditor([{type: "embed", props: {kind: "diagram", targetId: "d-1", labelSnapshot: "保存时的标题"}}]);
  await act(async () => root.render(<NoteEditorSurface editor={editor} onChange={() => undefined}/>));
  await vi.waitFor(() => expect(host.querySelector(".note-embed--unavailable")).not.toBeNull());
  expect(host.querySelector(".note-embed-title")?.textContent).toBe("保存时的标题");
  expect(host.querySelector("button.note-embed")).toBeNull();
  // The block is the document's own content: converting it back keeps it as it was stored.
  expect(stored(editor)).toEqual([expect.objectContaining({type: "embed",
    content: {kind: "embed", embedKind: "diagram", targetId: "d-1", labelSnapshot: "保存时的标题"}})]);
});
