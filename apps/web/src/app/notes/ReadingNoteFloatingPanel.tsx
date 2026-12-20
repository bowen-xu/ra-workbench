import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { NoteFloatingWindow } from "../../core/components/note-window/NoteFloatingWindow";
import { Skeleton } from "../../core/public/ui";
import { noteBlockId, notePageId, type ReadingNoteBlock } from "@research-assistant/core/notes";
import type { NoteDocumentSnapshot } from "@research-assistant/data/notes";
import { useNotesClient, useNotesVersion } from "../../core/features/notes/NotesClient";
import {CoreNoteWorkspace as NotesWorkspace} from "../../core/public/noteWorkspace";
import type {WorkspaceClosePort as NoteWorkspacePort} from "../../core/contracts/workbench";
import { hasLegacyReadingRecoveryDraft, migrateReadingNoteRecoveryDraft } from "../../core/features/notes/workspace/noteRecovery";
import "../../core/features/notes/reading-notes/ReadingNoteFloatingPanel.css";
import { OPEN_FLOATING_NOTE_EVENT, type OpenFloatingNoteOptions } from "../../core/features/notes/workspace/openFloatingNote";
import { openNoteDocumentTab } from "../../core/features/notes/workspace/openNoteDocumentTab";
import { NOTE_PAGE_TRASH_EVENT, type NotePageTrashRequest } from "../../core/features/notes/workspace/notePageTrash";
import { LINKED_NOTE_TRASH_EVENT } from "../../core/features/notes/reading-notes/linkedNotePanelActions";
import { notify } from "../../core/services/notifications";
import { READING_NOTE_PANEL_TRANSFER, type ReadingNotePanelTransferRequest } from "../../core/features/notes/reading-notes/readingNotePanelTransfer";
import {getReaderCloseCoordinator} from "../../core/workspace/DocumentCloseCoordinator";

function ReadingNoteFloatingSkeleton(): React.JSX.Element {
  return (
    <div
      className="reading-note-editor-loading flex flex-1 flex-col gap-3.5 bg-card p-4 text-card-foreground dark:bg-background"
      role="status"
      aria-busy="true"
    >
      <span className="sr-only">正在载入笔记编辑器…</span>
      <div aria-hidden="true" className="flex h-9 items-center justify-between gap-2 border-b border-border pb-2">
        <Skeleton aria-hidden="true" className="h-5 w-28 rounded-full" />
        <div className="flex items-center gap-1.5">
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
          <Skeleton aria-hidden="true" className="size-6 rounded-full" />
        </div>
      </div>
      <div aria-hidden="true" className="flex flex-col gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2.5">
        <Skeleton aria-hidden="true" className="h-3 w-11/12 rounded-md" />
        <Skeleton aria-hidden="true" className="h-3 w-3/4 rounded-md" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-2.5 pt-1">
        <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
        <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
      </div>
    </div>
  );
}

/** App-owned non-modal host; route changes do not own the document session. */
export function ReadingNoteFloatingPanel(): React.JSX.Element | null {
  const client = useNotesClient(), version = useNotesVersion();
  const [note, setNote] = useState<ReadingNoteBlock>();
  const [linkedDocument, setLinkedDocument] = useState<NoteDocumentSnapshot>();
  const linkedPage = linkedDocument?.page;
  const [annotationKind, setAnnotationKind] = useState<"concept" | "statement">();
  const [customTitle, setCustomTitle] = useState<string>();
  const [customCompactHeader, setCustomCompactHeader] = useState<boolean>();
  const clearLinkedPresentation = useCallback(() => {
    setAnnotationKind(undefined);
    setCustomTitle(undefined);
    setCustomCompactHeader(undefined);
  }, []);
  const linkedPageRef = useRef(linkedPage); linkedPageRef.current = linkedPage;
  const noteRef = useRef(note); noteRef.current = note;
  const setError = useCallback((message: string | undefined) => { if (message) notify.error(message); }, []);
  const [legacyCollision, setLegacyCollision] = useState(false);
  const [recoverySession, setRecoverySession] = useState(0);
  const workspace = useRef<NoteWorkspacePort>(null), panel = useRef<HTMLElement>(null);
  const pending = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const focusEditor = (): void => {
    const editor = panel.current?.querySelector<HTMLElement>(".bn-editor[contenteditable='true'], .bn-editor [contenteditable='true']");
    (editor ?? panel.current)?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const transfer = (event: Event): void => {
      const request = (event as CustomEvent<ReadingNotePanelTransferRequest>).detail;
      if (!request || (request.pageId !== noteRef.current?.pageId && request.pageId !== linkedPageRef.current?.id)) return;
      event.preventDefault();
      if (pending.current) { request.resolve(false); return; }
      pending.current = true;
      void (async () => {
        try {
          const ready = !workspace.current || await workspace.current.prepareClose();
          if (ready && alive.current) { setNote(undefined); setLinkedDocument(undefined); clearLinkedPresentation(); setLegacyCollision(false); }
          request.resolve(ready && alive.current);
        } catch (reason) { setError(reason instanceof Error ? reason.message : "笔记编辑状态尚未保存"); request.resolve(false); }
        finally { pending.current = false; }
      })();
    };
    window.addEventListener(READING_NOTE_PANEL_TRANSFER, transfer);
    return () => window.removeEventListener(READING_NOTE_PANEL_TRANSFER, transfer);
  }, [clearLinkedPresentation, setError]);
  const open = useCallback(async (id: string, kind: "reading" | "linked" | "concept" | "statement" = "reading", options?: OpenFloatingNoteOptions) => {
    if (pending.current) return;
    const nextTitle = options?.title?.trim() || undefined;
    const nextCompactHeader = options?.compactHeader;
    if ((kind === "reading" && (noteRef.current?.id === id || noteRef.current?.pageId === id)) || (kind !== "reading" && linkedPageRef.current?.id === id)) {
      if (kind === "linked") {
        setAnnotationKind(undefined);
        setCustomTitle(nextTitle);
        setCustomCompactHeader(nextCompactHeader);
      } else if (kind === "concept" || kind === "statement") {
        setAnnotationKind(kind);
        setCustomTitle(undefined);
        setCustomCompactHeader(undefined);
      }
      focusEditor();
      return;
    }
    pending.current = true;
    try {
      if (workspace.current && !await workspace.current.prepareClose()) return;
      if (kind !== "reading") {
        const target = await client.gateway.loadDocument(notePageId(id));
        if (alive.current) {
          setNote(undefined);
          setLinkedDocument(target);
          setAnnotationKind(kind === "linked" ? undefined : kind);
          setCustomTitle(kind === "linked" ? nextTitle : undefined);
          setCustomCompactHeader(kind === "linked" ? nextCompactHeader : undefined);
          setLegacyCollision(false);
          setError(undefined);
        }
        return;
      }
      const target = await client.gateway.getReadingNote(noteBlockId(id));
      if (!target.pageId) throw new Error("阅读笔记尚未迁移为文档。");
      const migration = migrateReadingNoteRecoveryDraft(target.id, target.pageId);
      if (alive.current) {
        setLinkedDocument(undefined);
        clearLinkedPresentation();
        setNote(target);
        setLegacyCollision(migration === "collision" || hasLegacyReadingRecoveryDraft(target.id, target.pageId));
        setError(undefined);
      }
    } catch (reason: unknown) { if (alive.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = false; }
  }, [clearLinkedPresentation, client, setError]);
  useEffect(() => {
    const listener = (event: Event) => { const id = (event as CustomEvent<unknown>).detail; if (typeof id === "string") void open(id); };
    const linkedListener = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail === "string") {
        void open(detail, "linked");
        return;
      }
      if (detail && typeof detail === "object") {
        const record = detail as { pageId?: unknown; title?: unknown; compactHeader?: unknown };
        if (typeof record.pageId === "string") {
          const title = typeof record.title === "string" ? record.title.trim() : "";
          const options: OpenFloatingNoteOptions = {
            ...(title ? { title } : {}),
            ...(typeof record.compactHeader === "boolean" ? { compactHeader: record.compactHeader } : {}),
          };
          void open(record.pageId, "linked", options);
        }
      }
    };
    const annotationListener = (event: Event) => {
      const value=(event as CustomEvent<{pageId?:unknown;kind?:unknown}>).detail;
      if(value && typeof value.pageId === "string" && (value.kind === "concept" || value.kind === "statement"))void open(value.pageId,value.kind);
    };
    const linkedDeleted = (event: Event) => { if ((event as CustomEvent<unknown>).detail === linkedPageRef.current?.id) { setLinkedDocument(undefined); clearLinkedPresentation(); setError(undefined); } };
    const deleted = (event: Event) => {
      if ((event as CustomEvent<unknown>).detail === noteRef.current?.id) { setNote(undefined); clearLinkedPresentation(); setError(undefined); setLegacyCollision(false); }
    };
    window.addEventListener("research-assistant:open-reading-note", listener);
    window.addEventListener(OPEN_FLOATING_NOTE_EVENT, linkedListener);
    window.addEventListener("research-assistant:open-annotation-note", annotationListener);
    window.addEventListener("research-assistant:linked-note-deleted", linkedDeleted);
    window.addEventListener("research-assistant:reading-note-deleted", deleted);
    return () => { window.removeEventListener("research-assistant:open-annotation-note", annotationListener); window.removeEventListener(OPEN_FLOATING_NOTE_EVENT, linkedListener); window.removeEventListener("research-assistant:linked-note-deleted", linkedDeleted); window.removeEventListener("research-assistant:open-reading-note", listener); window.removeEventListener("research-assistant:reading-note-deleted", deleted); };
  }, [clearLinkedPresentation, open, setError]);
  useEffect(() => {
    const listener = (event: Event): void => {
      const request = (event as CustomEvent<NotePageTrashRequest>).detail;
      if (!request || typeof request.pageId !== "string" || typeof request.resolve !== "function" || typeof request.reject !== "function") return;
      event.preventDefault();
      if (pending.current) { request.reject(new Error("笔记操作尚未完成，请稍后重试。")); return; }
      pending.current = true;
      void (async () => {
        try {
          const isOpen = linkedPageRef.current?.id === request.pageId || noteRef.current?.pageId === request.pageId;
          if (isOpen && workspace.current && !await workspace.current.prepareClose(true)) throw new Error("请先保存或解决当前笔记草稿的冲突，再删除。草稿已保留。");
          if (!await getReaderCloseCoordinator().preparePage(request.pageId)) throw new Error("请先保存或解决当前笔记草稿的冲突，再删除。草稿已保留。");
          const current = await client.gateway.loadDocument(request.pageId);
          await client.mutate(gateway => gateway.setPageStatus({ id: request.pageId, status: "trashed", expectedRevision: current.page.revision }));
          if (isOpen && alive.current) { setLinkedDocument(undefined); clearLinkedPresentation(); setNote(undefined); setError(undefined); }
          request.resolve();
        } catch (reason) { request.reject(reason); }
        finally { pending.current = false; }
      })();
    };
    window.addEventListener(NOTE_PAGE_TRASH_EVENT, listener);
    window.addEventListener(LINKED_NOTE_TRASH_EVENT, listener);
    return () => {
      window.removeEventListener(NOTE_PAGE_TRASH_EVENT, listener);
      window.removeEventListener(LINKED_NOTE_TRASH_EVENT, listener);
    };
  }, [client]);
  useEffect(() => {
    const id = noteRef.current?.id;
    if (!id) return;
    let current = true;
    void client.gateway.getReadingNote(id).then(next => {
      if (current && noteRef.current?.id === id) {
        setNote(next);
        if (next.pageId && hasLegacyReadingRecoveryDraft(next.id, next.pageId)) setLegacyCollision(true);
      }
    })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { current = false; };
  }, [client, version]);
  async function restoreLegacyDraft() {
    const target = noteRef.current;
    if (!target?.pageId || pending.current) return;
    pending.current = true;
    try {
      if (!await workspace.current?.prepareClose(true)) { setError("请先保存或解决当前文档草稿的版本冲突，再恢复旧阅读草稿。两份草稿均已保留。"); return; }
      if (migrateReadingNoteRecoveryDraft(target.id, target.pageId) === "collision") throw new Error("当前文档仍有恢复草稿，请先核对保存结果。");
      if (alive.current) { setLegacyCollision(hasLegacyReadingRecoveryDraft(target.id, target.pageId)); setRecoverySession(value => value + 1); setError(undefined); }
    } catch (reason: unknown) { if (alive.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = false; }
  }
  const pageId = note?.pageId ?? linkedPage?.id;
  const title = linkedPage
    ? customTitle ?? (annotationKind === "concept" ? "概念笔记" : annotationKind === "statement" ? "语句笔记" : "文献笔记")
    : "阅读笔记";
  const compactHeader = !!linkedPage && (customCompactHeader ?? !!annotationKind);
  return <NoteFloatingWindow open={!!pageId} identity={pageId ?? "closed"} title={title} label={`${title}编辑面板`}
    closeLabel="关闭阅读笔记" resizeLabel="阅读笔记" panelRef={panel} session={{
      prepareClose: async () => !workspace.current || await workspace.current.prepareClose(),
      openTab: accepted => pageId ? openNoteDocumentTab({kind: "page", pageId}, accepted) : Promise.resolve(false),
      dismiss: () => { setNote(undefined); setLinkedDocument(undefined); clearLinkedPresentation(); setError(undefined); setLegacyCollision(false); },
      reportError: reason => setError(reason instanceof Error ? reason.message : String(reason)),
      beginOperation: () => { if (pending.current) return false; pending.current = true; return true; },
      endOperation: () => { pending.current = false; },
    }}>
    {legacyCollision && <div className="reading-note-recovery-notice" role="status">当前文档与旧阅读草稿均已保留。保存当前文档后可恢复旧草稿进行版本比较。<button type="button" onClick={() => void restoreLegacyDraft()}>恢复旧阅读草稿</button></div>}
    {pageId && <Suspense fallback={<ReadingNoteFloatingSkeleton />}><NotesWorkspace key={`${pageId}:${recoverySession}`} ref={workspace} embedded compactHeader={compactHeader} initialPageId={pageId} initialSnapshot={linkedDocument} {...(note ? { readingSource: note } : {})} /></Suspense>}
  </NoteFloatingWindow>;
}
