// @vitest-environment happy-dom
import {BlockNoteEditor} from "@blocknote/core";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {DefaultReactSuggestionItem} from "@blocknote/react";
import type {NoteEmbedKind, NoteEmbedProvider} from "@research-assistant/workbench-sdk/domain-capabilities";
import type {NoteEmbedSource} from "./noteEmbeds";
import {buildNoteEmbedSlashItems, insertNoteEmbed, noteSurfaceSlashItems, NOTE_EMBED_MENU_GROUP, type NoteEmbedEditor} from "./noteEmbedCommands";
import {NOTE_MENU_PRIORITIES} from "./noteEditingCommands";
import {baseBlockEditorSchema} from "./baseSchema";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../runtime/appRuntime";
import {provideCapabilityService} from "../../runtime/plugins/capabilityServices";

let previous: AppRuntime;
beforeEach(() => {
  previous = getAppRuntime();
  selectAppRuntime({mode: "browser", storage: previous.storage, gateways: {}, dispose() {}});
});
afterEach(() => selectAppRuntime(previous));
const provideDiagramKind = () => provideKinds([{kind: "diagram", title: "图稿", menu: {aliases: ["矢量图"]}}]);
const provideKinds = (kinds: readonly NoteEmbedKind[]) => provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined,
  service: {kinds: async () => kinds}, available: () => true});
const surface = (query: string, embeds: boolean, additional: readonly DefaultReactSuggestionItem[] = []) => noteSurfaceSlashItems({
  editor: BlockNoteEditor.create({schema: baseBlockEditorSchema}) as unknown as Parameters<typeof noteSurfaceSlashItems>[0]["editor"],
  query, embeds, additional, onChooseEmbed: () => undefined,
});
/** The host's own commands as the note lists them: one with pictures, one with links. */
const hostCommands = (): DefaultReactSuggestionItem[] => [
  {title: "图片或附件", priority: NOTE_MENU_PRIORITIES.media, onItemClick: () => undefined},
  {title: "新页面", priority: NOTE_MENU_PRIORITIES.references, onItemClick: () => undefined},
];

const source = (patch: Partial<NoteEmbedSource> = {}): NoteEmbedSource =>
  ({kind: "diagram", title: "图稿", menu: undefined, pluginId: "diagram", provider: {} as NoteEmbedProvider, ...patch});
const item = {targetId: "d-1", title: "架构草图"};
type Editor = NoteEmbedEditor & Record<string, ReturnType<typeof vi.fn>>;
function editor(block: NoteEmbedEditor["getBlock"] extends (...args: never[]) => infer R ? R : never = undefined): Editor {
  return {
    getTextCursorPosition: vi.fn(() => ({block: {id: "cursor"}})),
    getBlock: vi.fn(() => block),
    updateBlock: vi.fn(() => undefined),
    insertBlocks: vi.fn(() => undefined),
  };
}
const paragraph = (content: readonly unknown[]) => ({type: "paragraph", content, children: []});
const embed = {type: "embed", props: {kind: "diagram", targetId: "d-1", labelSnapshot: "架构草图"}};

it("adds one `/` entry per kind and tells where `/` was typed", () => {
  const choose = vi.fn();
  const [entry] = buildNoteEmbedSlashItems([source()], choose);
  expect(entry).toMatchObject({title: "图稿", subtext: "插入图稿的引用", aliases: ["embed", "diagram"], group: NOTE_EMBED_MENU_GROUP});
  expect(entry.icon).toBeDefined();
  // Upstream passes the editor although it types the callback without it.
  const current = editor();
  (entry.onItemClick as unknown as (passed: NoteEmbedEditor) => void)(current);
  expect(choose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({kind: "diagram"}), "cursor");
});

it("takes the entry's text and group from the provider", () => {
  const [entry] = buildNoteEmbedSlashItems([source({menu: {subtext: "引用一张图", aliases: ["矢量图"], group: "外部内容"}})], () => undefined);
  expect(entry).toMatchObject({subtext: "引用一张图", aliases: ["矢量图", "embed", "diagram"], group: "外部内容"});
});

it("replaces the empty paragraph `/` was typed in", () => {
  const current = editor(paragraph([]));
  insertNoteEmbed(current, source(), item, "typed");
  expect(current.updateBlock).toHaveBeenCalledExactlyOnceWith("typed", embed);
  expect(current.insertBlocks).not.toHaveBeenCalled();
  expect(current.getTextCursorPosition).not.toHaveBeenCalled();
});

it("keeps text typed meanwhile and puts the block after it", () => {
  const current = editor(paragraph([{type: "text", text: "x"}]));
  insertNoteEmbed(current, source(), item, "typed");
  expect(current.insertBlocks).toHaveBeenCalledExactlyOnceWith([embed], "typed", "after");
  expect(current.updateBlock).not.toHaveBeenCalled();
});

it("falls back to the cursor for a block that no longer exists", () => {
  const current = editor(undefined);
  insertNoteEmbed(current, source(), item, "removed");
  expect(current.insertBlocks).toHaveBeenCalledExactlyOnceWith([embed], "cursor", "after");
});

it("lists an offered kind in the `/` menu only of a surface that lists embeds, after its editing commands", async () => {
  provideDiagramKind();
  const listed = (await surface("", true)).map(entry => entry.title);
  expect(listed.filter(title => title === "图稿")).toEqual(["图稿"]);
  // A kind whose provider chose no place comes after the commands that shape
  // existing blocks.
  expect(listed.indexOf("图稿")).toBe(listed.length - 1);
  expect((await surface("", false)).map(entry => entry.title)).not.toContain("图稿");
});

it("stands where its provider's priority says, among the note's commands and the host's own", async () => {
  const offered = ["置顶内容", "草稿", "图表", "图稿", "坏优先级", "非数值"];
  provideKinds([
    {kind: "pin", title: "置顶内容", menu: {priority: NOTE_MENU_PRIORITIES.blocks + 100}},
    {kind: "sketch", title: "草稿", menu: {priority: NOTE_MENU_PRIORITIES.media}},
    {kind: "diagram", title: "图稿"},
    {kind: "chart", title: "图表", menu: {priority: NOTE_MENU_PRIORITIES.media}},
    {kind: "broken", title: "坏优先级", menu: {priority: Number.NaN}},
    {kind: "text", title: "非数值", menu: {priority: "300" as unknown as number}},
  ]);
  const titles = (await surface("", true, hostCommands())).map(entry => entry.title as string);
  // Higher comes first, even before the note's own first command.
  expect(titles[0]).toBe("置顶内容");
  // After the command group of its priority and before the next one; entries
  // of one priority keep the order their provider listed them.
  expect(titles.slice(titles.indexOf("图片或附件"), titles.indexOf("新页面") + 1)).toEqual(["图片或附件", "草稿", "图表", "新页面"]);
  // A priority that is not a finite number places an entry like none: last.
  expect(titles.slice(-3)).toEqual(["图稿", "坏优先级", "非数值"]);
  // The commands keep the order they were built in.
  const commands = (await surface("", false, hostCommands())).map(entry => entry.title);
  expect(titles.filter(title => !offered.includes(title))).toEqual(commands);
});

it("gives an entry only a priority that is a finite number", () => {
  const [kept, dropped] = buildNoteEmbedSlashItems([
    source({menu: {priority: NOTE_MENU_PRIORITIES.formulas}}), source({menu: {priority: Number.POSITIVE_INFINITY}}),
  ], () => undefined);
  expect(kept.priority).toBe(NOTE_MENU_PRIORITIES.formulas);
  expect("priority" in dropped).toBe(false);
});

it("finds an offered kind by its title or by an alias the provider named", async () => {
  provideDiagramKind();
  expect((await surface("图稿", true)).map(entry => entry.title)).toEqual(["图稿"]);
  expect((await surface("矢量图", true)).map(entry => entry.title)).toEqual(["图稿"]);
  expect((await surface("diagram", true)).map(entry => entry.title)).toEqual(["图稿"]);
  expect(await surface("图稿", false)).toEqual([]);
});

it("keeps the editing commands of a surface that offers no embed content", async () => {
  const listed = (await surface("", true)).map(entry => entry.title);
  expect(listed.length).toBeGreaterThan(0);
  expect(listed.some(title => (title ?? "").includes("图稿"))).toBe(false);
});
