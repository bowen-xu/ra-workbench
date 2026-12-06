/** Formats that have a rendered preview. Every other file stays in the plain-text editor. */
export type TextDocumentPreviewKind = "markdown";

export const TEXT_DOCUMENT_PREVIEW_LABELS: Record<TextDocumentPreviewKind, string> = { markdown: "Markdown" };

const MARKDOWN_EXTENSIONS: ReadonlySet<string> = new Set(["md", "markdown"]);

/** Decides by the final file-name extension only; the directory and the stem never matter. */
export function textDocumentPreviewKind(path: string): TextDocumentPreviewKind | undefined {
  const name = path.split(/[\\/]/u).at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return undefined;
  return MARKDOWN_EXTENSIONS.has(name.slice(dot + 1).toLowerCase()) ? "markdown" : undefined;
}
