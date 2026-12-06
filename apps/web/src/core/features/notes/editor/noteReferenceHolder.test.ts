import {expect, it, vi} from "vitest";
import {NotesGatewayError} from "@research-assistant/data/notes";
import {noteBlockId, notePageId, type NoteBlockV1, type NoteDocumentV1, type NotePage} from "@research-assistant/core/notes";
import {registerNoteEmbedRefresh} from "../../../components/block-editor/noteEmbedRefresh";
import {NOTE_REFERENCE_HOLDER, confirmNoteReference, describeNoteReference, receiveNoteReference} from "./noteReferenceHolder";

const gateway = vi.hoisted(() => ({loadDocument: vi.fn()}));
vi.mock("../gateways", () => ({getNotesGateway: () => gateway}));

const text = (id: string, value: string): NoteBlockV1 =>
  ({id: noteBlockId(id), type: "paragraph", props: {}, children: [], content: {kind: "inline", items: [{type: "text", text: value, styles: []}]}});
const embed = (id: string, embedKind: string, targetId: string): NoteBlockV1 =>
  ({id: noteBlockId(id), type: "embed", props: {}, children: [], content: {kind: "embed", embedKind, targetId, labelSnapshot: "标签"}});
const page = (status: NotePage["status"] = "active"): NotePage => ({
  id: notePageId("page-1"), title: "笔记", position: 0, status, isFavorite: false, revision: 3, schemaVersion: 1,
  projectIds: [], tagIds: [], createdAt: "2026-12-06T00:00:00.000Z", updatedAt: "2026-12-06T00:00:00.000Z",
});
const saved = (blocks: readonly NoteBlockV1[], status: NotePage["status"] = "active") => {
  gateway.loadDocument.mockResolvedValue({page: page(status), document: {schemaVersion: 1, pageId: notePageId("page-1"), blocks} satisfies NoteDocumentV1});
};
const link = {holder: NOTE_REFERENCE_HOLDER, holderId: "page-1", placementId: "b-1", targetId: "d-1"};
const change = {kind: "diagram", targetId: "d-1"};

it("answers the handshake from what the note saved", async () => {
  saved([embed("b-1", "diagram", "d-1"), text("b-2", "说明")]);
  await expect(confirmNoteReference(link, change)).resolves.toBe("alive");
  expect(gateway.loadDocument).toHaveBeenCalledExactlyOnceWith(notePageId("page-1"));
  // The block that held the reference was removed.
  saved([text("b-2", "说明")]);
  await expect(confirmNoteReference(link, change)).resolves.toBe("gone");
  // The block at that place points at another diagram.
  saved([embed("b-1", "diagram", "d-2")]);
  await expect(confirmNoteReference(link, change)).resolves.toBe("gone");
  // A block of another kind at that place is not this reference.
  saved([embed("b-1", "chart", "d-1")]);
  await expect(confirmNoteReference(link, change)).resolves.toBe("gone");
  // A nested placement counts.
  saved([{...text("b-2", "父块"), children: [embed("b-1", "diagram", "d-1")]}]);
  await expect(confirmNoteReference(link, change)).resolves.toBe("alive");
});

it("says gone for a page that is not there any more or in the trash, and keeps a link whose read failed", async () => {
  gateway.loadDocument.mockRejectedValue(new NotesGatewayError("not_found", "笔记不存在"));
  await expect(confirmNoteReference(link, change)).resolves.toBe("gone");
  saved([embed("b-1", "diagram", "d-1")], "trashed");
  await expect(confirmNoteReference(link, change)).resolves.toBe("gone");
  // A note in the trash that was put back carries its references again.
  saved([embed("b-1", "diagram", "d-1")], "archived");
  await expect(confirmNoteReference(link, change)).resolves.toBe("alive");
  // A read that failed says nothing about the link; it stands until asked again.
  gateway.loadDocument.mockRejectedValue(new NotesGatewayError("conflict", "读取失败"));
  await expect(confirmNoteReference(link, change)).resolves.toBe("unavailable");
  gateway.loadDocument.mockRejectedValue(new Error("gateway_unavailable"));
  await expect(confirmNoteReference(link, change)).resolves.toBe("unavailable");
});

it("calls a note by its saved title, and gives no name for a note that cannot be read", async () => {
  gateway.loadDocument.mockResolvedValue({page: {...page("trashed"), title: "引用通知测试"}, document: {schemaVersion: 1, pageId: notePageId("page-1"), blocks: []} satisfies NoteDocumentV1});
  // A note in the trash still has the title a report names it by.
  await expect(describeNoteReference("page-1")).resolves.toBe("笔记「引用通知测试」");
  gateway.loadDocument.mockRejectedValue(new NotesGatewayError("not_found", "笔记不存在"));
  await expect(describeNoteReference("page-1")).resolves.toBeUndefined();
});

it("asks for the block at the place the link names to read its content again, and for no other", async () => {
  const told = vi.fn(), sameBlockElsewhere = vi.fn(), otherPlacement = vi.fn(), otherTarget = vi.fn();
  const end = [
    registerNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "b-1"}, told),
    // Two surfaces may show the one block; each of them reads.
    registerNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "b-1"}, sameBlockElsewhere),
    registerNoteEmbedRefresh({kind: "diagram", targetId: "d-1", placementId: "b-9"}, otherPlacement),
    registerNoteEmbedRefresh({kind: "diagram", targetId: "d-2", placementId: "b-1"}, otherTarget),
  ];
  try {
    await expect(receiveNoteReference(link, change)).resolves.toBeUndefined();
    expect(told).toHaveBeenCalledExactlyOnceWith({kind: "diagram", targetId: "d-1", placementId: "b-1"});
    expect(sameBlockElsewhere).toHaveBeenCalledExactlyOnceWith({kind: "diagram", targetId: "d-1", placementId: "b-1"});
    expect(otherPlacement).not.toHaveBeenCalled();
    expect(otherTarget).not.toHaveBeenCalled();
    // A block that is not showing any more is not asked.
    end[0]!(); end[1]!();
    told.mockClear(); sameBlockElsewhere.mockClear();
    await receiveNoteReference(link, change);
    expect(told).not.toHaveBeenCalled();
    expect(sameBlockElsewhere).not.toHaveBeenCalled();
  } finally { for (const finish of end) finish(); }
  // A notice for which no block is showing reaches nobody and fails nothing.
  await expect(receiveNoteReference(link, change)).resolves.toBeUndefined();
});
