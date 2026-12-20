export const OPEN_FLOATING_NOTE_EVENT = "research-assistant:open-linked-note";

export interface OpenFloatingNoteOptions {
  readonly title?: string;
  readonly compactHeader?: boolean;
}

export interface OpenFloatingNoteDetail extends OpenFloatingNoteOptions {
  readonly pageId: string;
}

/** Opens a note page in the app-owned floating note panel. */
export function openFloatingNote(pageId: string, options?: OpenFloatingNoteOptions): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  const trimmedTitle = options?.title?.trim();
  const detail: OpenFloatingNoteDetail = {
    pageId,
    ...(trimmedTitle ? { title: trimmedTitle } : {}),
    ...(options?.compactHeader !== undefined ? { compactHeader: options.compactHeader } : {}),
  };
  window.dispatchEvent(new CustomEvent<OpenFloatingNoteDetail>(OPEN_FLOATING_NOTE_EVENT, { detail }));
}
