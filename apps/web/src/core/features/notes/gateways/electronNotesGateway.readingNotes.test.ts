import {afterEach, expect, test, vi} from "vitest";
import {noteBlockId} from "@research-assistant/core/notes";
import {NotesGatewayError} from "@research-assistant/data/notes";
import {catalogErrorMessage} from "../noteCatalogError";

const providerState = {current: undefined as undefined | Record<string, unknown>};

vi.mock("../../../public/domainCapabilities", () => ({
  getOptionalCapability: (id: string, version: number) =>
    id === "source.readingNotes" && version === 1 ? providerState.current : undefined,
}));

import {electronNotesGateway} from "./electronNotesGateway";

afterEach(() => {
  providerState.current = undefined;
});

test("electronNotesGateway normalizes plain plugin declared errors from source.readingNotes into NotesGatewayError", async () => {
  providerState.current = {
    getReadingNote: vi.fn(async () => {
      throw {code: "not_found", message: "找不到笔记对象", outcome: "rolledBack"};
    }),
    updateReadingNote: vi.fn(async () => {
      throw {code: "revision_conflict", message: "版本冲突", currentRevision: 7};
    }),
  };

  await expect(electronNotesGateway.getReadingNote(noteBlockId("ordinary-page"))).rejects.toSatisfy(
    (error: unknown) => error instanceof NotesGatewayError && error.code === "not_found" && error.message === "找不到笔记对象",
  );
  await expect(electronNotesGateway.updateReadingNote({id: noteBlockId("r1"), expectedRevision: 6, body: "next"})).rejects.toSatisfy(
    (error: unknown) => error instanceof NotesGatewayError && error.code === "revision_conflict" && error.currentRevision === 7,
  );
});

test("catalogErrorMessage formats plain declared error objects instead of [object Object]", () => {
  expect(catalogErrorMessage({code: "not_found", message: "找不到笔记对象"})).toBe("not_found: 找不到笔记对象");
  expect(catalogErrorMessage({code: "revision_conflict", message: "版本冲突", currentRevision: 3})).toBe("revision_conflict: 版本冲突（当前代次 3）");
});
