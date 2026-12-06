// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {noteBlockId, notePageId, type NoteBlockV1, type NoteDocumentV1} from "@research-assistant/core/notes";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../../runtime/appRuntime";
import {provideCapabilityService} from "../../../runtime/plugins/capabilityServices";
import {notifyNoteEmbeds, noteEmbedPlacements} from "./noteEmbedLifecycle";

const notifications = vi.hoisted(() => ({error: vi.fn()}));
vi.mock("../../../services/notifications", () => ({notify: notifications}));

let previous: AppRuntime;
beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  selectAppRuntime({mode: "browser", storage: getAppRuntime().storage, gateways: {}, dispose() {}});
  notifications.error.mockReset();
});
afterEach(() => selectAppRuntime(previous));

const text = (id: string, value: string): NoteBlockV1 => ({id: noteBlockId(id), type: "paragraph", props: {}, children: [], content: {kind: "inline", items: [{type: "text", text: value, styles: []}]}});
const embed = (id: string, embedKind: string, targetId: string, labelSnapshot = "标签"): NoteBlockV1 =>
  ({id: noteBlockId(id), type: "embed", props: {}, children: [], content: {kind: "embed", embedKind, targetId, labelSnapshot}});
const document = (blocks: readonly NoteBlockV1[]): NoteDocumentV1 => ({schemaVersion: 1, pageId: notePageId("page-1"), blocks});
const placement = (id: string, targetId: string, labelSnapshot = "标签") => ({blockId: id, targetId, labelSnapshot});

it("groups the embeds of a document by kind, including nested ones", () => {
  const placements = noteEmbedPlacements(document([
    embed("a", "diagram", "d-1"), text("b", "说明"),
    {...text("c", "父块"), children: [embed("d", "chart", "c-9", "季度"), embed("e", "diagram", "", "未选择")]},
  ]));
  expect(placements.get("diagram")).toEqual([placement("a", "d-1")]);
  expect(placements.get("chart")).toEqual([placement("d", "c-9", "季度")]);
  expect([...placements.keys()]).toEqual(["diagram", "chart"]);
  expect(noteEmbedPlacements(document([text("a", "无")])).size).toBe(0);
});

it("tells the provider of each kind which of its content the saved note holds", async () => {
  const onSaved = vi.fn(async () => undefined), otherSaved = vi.fn(async () => undefined);
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined,
    service: {kinds: async () => [{kind: "diagram", title: "图稿"}], onSaved}, available: () => true});
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "charts", packageKey: undefined,
    service: {kinds: async () => [{kind: "chart", title: "图表"}], onSaved: otherSaved}, available: () => true});
  const saved = document([embed("a", "diagram", "d-1"), embed("b", "diagram", "d-2", "第二张")]);
  await notifyNoteEmbeds("saved", saved);
  expect(onSaved).toHaveBeenCalledExactlyOnceWith({pageId: notePageId("page-1"), embeds: [placement("a", "d-1"), placement("b", "d-2", "第二张")]});
  expect(otherSaved).not.toHaveBeenCalled();
});

it("asks about a close and about a removal, saying whether it is permanent", async () => {
  const calls = {closed: vi.fn(), deleted: vi.fn()};
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined,
    service: {kinds: async () => [{kind: "diagram", title: "图稿"}], onClosed: calls.closed, onDeleted: calls.deleted}, available: () => true});
  const saved = document([embed("a", "diagram", "d-1")]);
  const note = {pageId: notePageId("page-1"), embeds: [placement("a", "d-1")]};
  await notifyNoteEmbeds("closed", saved);
  expect(calls.closed).toHaveBeenCalledExactlyOnceWith(note);
  expect(calls.deleted).not.toHaveBeenCalled();
  await notifyNoteEmbeds("deleted", saved, {permanent: false});
  expect(calls.deleted).toHaveBeenLastCalledWith(note, {permanent: false});
  await notifyNoteEmbeds("deleted", saved, {permanent: true});
  expect(calls.deleted).toHaveBeenLastCalledWith(note, {permanent: true});
  expect(notifications.error).not.toHaveBeenCalled();
});

it("reports a hook that fails against its plugin, and still answers", async () => {
  const working = vi.fn(async () => undefined);
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined,
    service: {kinds: async () => [{kind: "diagram", title: "图稿"}], onSaved: async () => { throw new Error("diagram_unavailable：存储不可用"); }}, available: () => true});
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "charts", packageKey: undefined,
    service: {kinds: async () => [{kind: "chart", title: "图表"}], onSaved: working}, available: () => true});
  const saved = document([embed("a", "diagram", "d-1"), embed("b", "chart", "c-1")]);
  await expect(notifyNoteEmbeds("saved", saved)).resolves.toBeUndefined();
  expect(working).toHaveBeenCalledOnce();
  const [message, options] = notifications.error.mock.calls[0] as unknown as [string, {id: string}];
  expect(message).toContain("note_embed_notice_failed");
  expect(message).toContain("插件 diagram");
  expect(message).toContain("笔记 page-1");
  expect(message).toContain("保存通知");
  expect(message).toContain("diagram_unavailable：存储不可用");
  // Repeated saves replace one report instead of stacking.
  expect(options.id).toBe("note-embed-notice:diagram:saved");
});

it("asks nothing when the note holds no embed or the provider has no hooks", async () => {
  const kinds = vi.fn(async () => [{kind: "diagram", title: "图稿"}]);
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined, service: {kinds}, available: () => true});
  await notifyNoteEmbeds("saved", document([text("a", "无")]));
  expect(kinds).not.toHaveBeenCalled();
  await notifyNoteEmbeds("closed", document([embed("a", "diagram", "d-1")]));
  expect(kinds).toHaveBeenCalledOnce();
  expect(notifications.error).not.toHaveBeenCalled();
});
