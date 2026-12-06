// @vitest-environment happy-dom
// A note that holds plugin content tells the plugin when that note was saved,
// released or removed. These notices never gate the save, the switch or the removal.
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteBlockId, notePageId, type NoteBlockV1, type NoteDocumentSnapshot } from "@research-assistant/core/notes";
import type { NotesGateway } from "@research-assistant/data/notes";
import type { DocumentSnapshot } from "@research-assistant/core/hbs";
import { NotesClient } from "../NotesClient";
import { useNoteDocumentSession } from "./useNoteDocumentSession";
import { getAppRuntime, selectAppRuntime, type AppRuntime } from "../../../runtime/appRuntime";
import { provideCapabilityService } from "../../../runtime/plugins/capabilityServices";
import type { AppHbsDocumentGateway } from "../../../services/hbsDocumentGateway";

const recovery = vi.hoisted(() => ({ saveNote: vi.fn(), loadNote: vi.fn(), clearNote: vi.fn() }));
vi.mock("./noteRecovery", () => ({ saveNoteRecoveryDraft: recovery.saveNote, loadNoteRecoveryDraft: recovery.loadNote, clearNoteRecoveryDraft: recovery.clearNote }));

const hooks = { onSaved: vi.fn(async () => undefined), onClosed: vi.fn(async () => undefined), onDeleted: vi.fn(async () => undefined) };
const cleanups: (() => Promise<void>)[] = [];
let previous: AppRuntime;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  previous = getAppRuntime();
  selectAppRuntime({mode: "browser", storage: previous.storage, gateways: {}, dispose() {}});
  provideCapabilityService({id: "note.embeds", version: 1, pluginId: "diagram", packageKey: undefined,
    service: {kinds: async () => [{kind: "diagram", title: "图稿"}], ...hooks}, available: () => true});
});
afterEach(async () => { for (const dispose of cleanups.splice(0)) await dispose(); selectAppRuntime(previous); vi.unstubAllGlobals(); });

async function mount<T>(hook: () => T) {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); let current!: T;
  function Harness() { current = hook(); return null; }
  await act(async () => root.render(<StrictMode><Harness /></StrictMode>));
  const unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  cleanups.push(unmount);
  return { get: () => current, unmount };
}
const settle = async (): Promise<void> => {
  await act(async () => { for (let turn = 0; turn < 8; turn++) await Promise.resolve(); });
};
const embed: NoteBlockV1 = { id: noteBlockId("embed"), type: "embed", props: {}, children: [],
  content: { kind: "embed", embedKind: "diagram", targetId: "d-1", labelSnapshot: "架构草图" } };
function snapshot(id = "page-1", revision = 3, text = "Saved", withEmbed = true): NoteDocumentSnapshot {
  const paragraph: NoteBlockV1 = { id: noteBlockId("block"), type: "paragraph", props: {}, children: [],
    content: { kind: "inline", items: [{ type: "text", text, styles: [] }] } };
  return { page: { id: notePageId(id), schemaVersion: 1, title: id, revision, position: 0, status: "active", isFavorite: false,
    projectIds: [], tagIds: [], createdAt: "now", updatedAt: "now" }, document: { schemaVersion: 1, pageId: notePageId(id), blocks: withEmbed ? [paragraph, embed] : [paragraph] } };
}
function pageFixture() {
  const gateway = { loadDocument: vi.fn(async (id: string) => snapshot(id)), listOutgoing: vi.fn(async () => []), listBacklinks: vi.fn(async () => []),
    saveDocument: vi.fn(async (request: { document: NoteDocumentSnapshot["document"]; expectedRevision: number }) => ({ ...snapshot(request.document.pageId, request.expectedRevision + 1), document: request.document })) };
  const documents = new Map<string, DocumentSnapshot<NoteDocumentSnapshot["document"]>>(), preserved = new Map<string, unknown>();
  const hbsGateway: AppHbsDocumentGateway = {
    read: vi.fn(async (_kind, id) => {
      const index = gateway.loadDocument.mock.calls.reduce((last, call, position) => call[0] === id ? position : last, -1);
      const loaded = index >= 0 ? await gateway.loadDocument.mock.results[index]!.value as NoteDocumentSnapshot : snapshot(id);
      let authority = documents.get(id);
      if (!authority || loaded.page.revision > authority.version) {
        authority = { version: loaded.page.revision, saved: loaded.document, baseline: authority?.baseline ?? loaded.document }; documents.set(id, authority);
      }
      return authority;
    }),
    commit: vi.fn(async (_kind, id, request) => {
      const saved = await gateway.saveDocument({ document: request.saved as NoteDocumentSnapshot["document"], expectedRevision: request.expectedVersion });
      const authority = { version: saved.page.revision, saved: saved.document, baseline: request.baseline as NoteDocumentSnapshot["document"] }; documents.set(id, authority);
      return { type: "receipt", requestId: request.id, snapshot: authority };
    }),
    readPreservation: vi.fn(async (_kind, id) => preserved.get(id) ?? null),
    savePreservation: vi.fn(async (_kind, id, checkpoint) => { preserved.set(id, checkpoint); return { revision: 1 }; }),
  };
  return { gateway, options: { client: new NotesClient(gateway as unknown as NotesGateway), hbsGateway, onError: vi.fn(), onNotice: vi.fn(), onLoaded: vi.fn() } };
}
const first = notePageId("page-1"), second = notePageId("page-2");
const held = (pageId: typeof first) => ({ pageId, embeds: [{ blockId: noteBlockId("embed"), targetId: "d-1", labelSnapshot: "架构草图" }] });

it("reports the saved content of a note, the release of its session, and its removal", async () => {
  const f = pageFixture(), h = await mount(() => useNoteDocumentSession(f.options));
  await act(async () => h.get().loadPage(first));
  await settle();
  // Opening and reading tell the plugin nothing.
  expect(hooks.onSaved).not.toHaveBeenCalled();
  await act(async () => { h.get().onDocumentChange(snapshot("page-1", 3, "Edited").document); await h.get().saveControllerRef.current?.flush(); });
  await settle();
  expect(hooks.onSaved).toHaveBeenCalledExactlyOnceWith(held(first));

  // A second page keeps the first one open for later: nothing was released.
  await act(async () => h.get().loadPage(second));
  await settle();
  expect(hooks.onClosed).not.toHaveBeenCalled();
  await act(async () => h.get().retain([second]));
  await settle();
  expect(hooks.onClosed).toHaveBeenCalledExactlyOnceWith(held(first));

  await act(async () => h.get().discardDeleted(second, { permanent: true }));
  await settle();
  expect(hooks.onDeleted).toHaveBeenCalledExactlyOnceWith(held(second), { permanent: true });
  // The removal is told first, then the release that follows it.
  expect(hooks.onClosed).toHaveBeenLastCalledWith(held(second));
  expect(hooks.onClosed).toHaveBeenCalledTimes(2);
  expect(h.get().retainedSessions).toEqual([]);
  expect(f.options.onError).not.toHaveBeenCalled();
});

it("tells the plugin nothing about a note without its content, or a page without an open session", async () => {
  const f = pageFixture();
  f.gateway.loadDocument.mockImplementation(async id => snapshot(id, 3, "Saved", false));
  const h = await mount(() => useNoteDocumentSession(f.options));
  await act(async () => h.get().loadPage(first));
  await act(async () => { h.get().onDocumentChange(snapshot("page-1", 3, "Edited", false).document); await h.get().saveControllerRef.current?.flush(); });
  await act(async () => h.get().retain([]));
  await act(async () => h.get().discardDeleted(second, { permanent: false }));
  await settle();
  expect(f.gateway.saveDocument).toHaveBeenCalledOnce();
  expect(hooks.onSaved).not.toHaveBeenCalled();
  expect(hooks.onClosed).not.toHaveBeenCalled();
  expect(hooks.onDeleted).not.toHaveBeenCalled();
});
