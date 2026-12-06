import {formatSourceLink, parseSourceLink, type SourceLink, type SourceLocator} from "@research-assistant/core/source";
import type {WorkspaceView} from "../../useWorkspaceNavigation";
import type {SourceNavigationLocation} from "../../contracts/sourceNavigation";

/** Validates a document address: a parseable `source://` path without a locator. */
export function textDocumentSource(source: string): SourceLink {
  const link = parseSourceLink(source);
  if (link.locator) throw new Error("text_document_source_invalid：文本来源地址不能带定位符。");
  return link;
}
/** The same address in canonical form, so differently encoded spellings share one entry. */
export function textDocumentAddress(source: string): string { return formatSourceLink(textDocumentSource(source)); }

export interface TextDocumentSourceEntry {readonly id: string; readonly owner: WorkspaceView}
const openDocuments = new Map<string, TextDocumentSourceEntry>();
const listeners = new Set<() => void>();
function claimed(): void { for (const listener of listeners) listener(); }
/** Which open text document claims each source address. */
export const textDocumentSources: {readonly get: (source: string) => TextDocumentSourceEntry | undefined} = {
  get: source => openDocuments.get(source),
};
/** Replaces the claimed addresses with exactly `entries`. */
export function trackTextDocumentSources(entries: readonly (readonly [source: string, entry: TextDocumentSourceEntry])[]): void {
  const next = new Map(entries);
  let changed = openDocuments.size !== next.size;
  for (const source of openDocuments.keys()) if (!next.has(source)) { openDocuments.delete(source); changed = true; }
  for (const [source, entry] of next) {
    const current = openDocuments.get(source);
    if (current && current.id === entry.id && current.owner === entry.owner) continue;
    openDocuments.set(source, entry); changed = true;
  }
  if (changed) claimed();
}
/** Resolves once an open document claims the address; rejects when none does in time. */
export function whenTextDocumentClaimed(source: string, timeoutMs: number): Promise<void> {
  if (openDocuments.has(source)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    // Another document's claim change must not end the wait for this address.
    const finish = () => { if (!openDocuments.has(source)) return; window.clearTimeout(timer); listeners.delete(finish); resolve(); };
    const timer = window.setTimeout(() => { listeners.delete(finish); reject(new Error("来源文本未能打开")); }, timeoutMs);
    listeners.add(finish);
  });
}

export interface TextDocumentFocusRequest {
  readonly source: string;
  readonly locator?: SourceLocator;
  readonly locate?: boolean;
  readonly resolve: (location?: SourceNavigationLocation) => void;
  readonly reject: (reason: unknown) => void;
}
export const REVEAL_TEXT_DOCUMENT_SOURCE = "research-assistant:reveal-text-document-source";
/** Asks the open text document with this address to show itself and focus `locator`.
 * False when no open document claims the address. */
export function revealTextDocumentSource(request: TextDocumentFocusRequest): boolean {
  const source = textDocumentAddress(request.source);
  if (!openDocuments.has(source)) return false;
  const event = new CustomEvent<TextDocumentFocusRequest>(REVEAL_TEXT_DOCUMENT_SOURCE, {detail: {...request, source}, cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
}
