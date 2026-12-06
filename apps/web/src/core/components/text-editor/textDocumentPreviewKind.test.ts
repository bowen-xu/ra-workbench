import { expect, it } from "vitest";
import { TEXT_DOCUMENT_PREVIEW_LABELS, textDocumentPreviewKind } from "./textDocumentPreviewKind";

it("offers the rendered view for Markdown file names only", () => {
  expect(textDocumentPreviewKind("draft.md")).toBe("markdown");
  expect(textDocumentPreviewKind("notes/draft.markdown")).toBe("markdown");
  expect(textDocumentPreviewKind("C:\\notes\\README.MD")).toBe("markdown");
  expect(textDocumentPreviewKind("v1.2.final.md")).toBe("markdown");
  expect(textDocumentPreviewKind("draft.mdx")).toBeUndefined();
  expect(textDocumentPreviewKind("draft.txt")).toBeUndefined();
  expect(textDocumentPreviewKind("draft")).toBeUndefined();
  // Only the file name counts, never a folder that merely looks like a file.
  expect(textDocumentPreviewKind("notes.md/readme")).toBeUndefined();
  expect(textDocumentPreviewKind("draft.md/")).toBeUndefined();
  expect(textDocumentPreviewKind(".md")).toBeUndefined();
  expect(textDocumentPreviewKind("draft.")).toBeUndefined();
  expect(TEXT_DOCUMENT_PREVIEW_LABELS.markdown).toBe("Markdown");
});
