// @vitest-environment happy-dom
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SuggestionMenu } from "@blocknote/core/extensions";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  noteBlockId,
  notePageId,
  type NoteBlockV1,
  type NoteDocumentV1,
} from "@research-assistant/core/notes";
import type {
  NoteEditorExtensionPack,
  NoteEditorExtensionProvider,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { getAppRuntime, selectAppRuntime, type AppRuntime } from "../../../runtime/appRuntime";
import {
  CapabilityServiceError,
  notifyCapabilityAvailabilityChanged,
  provideCapabilityService,
  registerCapabilityActivationChecker,
} from "../../../runtime/plugins/capabilityServices";
import { NoteEditor } from "../editor/NoteEditor";
import type { NoteEditorInstance } from "../editor/noteEditorSchema";
import { NotesProvider } from "../NotesClient";
import { browserNotesGateway } from "../gateways/browserNotesGateway";
import { CoreNoteWorkspace } from "./CoreNoteWorkspace";

const notifications = vi.hoisted(() => ({
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
}));
vi.mock("../../../services/notifications", () => ({ notify: notifications }));

let host: HTMLDivElement;
let root: Root;
let previousRuntime: AppRuntime;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  previousRuntime = getAppRuntime();
  selectAppRuntime({ mode: "browser", storage: localStorage, gateways: {}, dispose() {} });
  notifications.warning.mockReset();
  notifications.error.mockReset();
  notifications.info.mockReset();
  notifications.success.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  for (const dispose of cleanups.splice(0)) dispose();
  await act(async () => root.unmount());
  host.remove();
  selectAppRuntime(previousRuntime);
  vi.unstubAllGlobals();
});

const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
};

function buildSampleBlocks(pageTitle: string): NoteBlockV1[] {
  return [
    {
      id: noteBlockId("h1"),
      type: "heading",
      props: { level: 1 },
      children: [],
      content: { kind: "inline", items: [{ type: "text", text: `${pageTitle} Overview`, styles: [] }] },
    },
    {
      id: noteBlockId("p1"),
      type: "paragraph",
      props: {},
      children: [],
      content: {
        kind: "inline",
        items: [
          { type: "text", text: "Leading prose ", styles: [] },
          {
            type: "inlineExtension",
            extensionId: "sample.inline-token",
            extensionLabel: "示例行内标记",
            payloadJson: "{\"token\":\"alpha-1\"}",
            fallbackText: "[T1]",
          },
          { type: "text", text: " trailing prose", styles: [] },
        ],
      },
    },
    {
      id: noteBlockId("h2"),
      type: "heading",
      props: { level: 2 },
      children: [],
      content: { kind: "inline", items: [{ type: "text", text: "Summary Section", styles: [] }] },
    },
    {
      id: noteBlockId("b1"),
      type: "extensionBlock",
      props: {},
      children: [],
      content: {
        kind: "extension",
        extensionId: "sample.summary-block",
        extensionLabel: "示例汇总块",
        payloadJson: "{\"items\":[\"a\",\"b\"]}",
        fallbackText: "汇总快照内容",
      },
    },
  ];
}

it("renders capability extensions and native TOC in CoreNoteWorkspace, degrades cleanly on unload, and preserves payloads across edit, HBS save, and reload", async () => {
  const created = await browserNotesGateway.createPage({ title: "Extension Integration Note" });
  const initialDoc: NoteDocumentV1 = {
    schemaVersion: 1,
    pageId: created.page.id,
    title: created.page.title,
    blocks: buildSampleBlocks("Alpha"),
  };
  await browserNotesGateway.saveDocument({
    document: initialDoc,
    expectedRevision: created.page.revision,
  });

  const pack: NoteEditorExtensionPack = {
    packId: "sample_ext_pack",
    inlineRenderers: {
      "sample.inline-token": (props) => (
        <span data-sample-inline="true" data-occ={props.occurrenceIndex}>
          {`TOKEN:${props.fallbackText}`}
        </span>
      ),
    },
    blockRenderers: {
      "sample.summary-block": (props) => (
        <div data-sample-block="true" data-occ-total={props.occurrences.length}>
          {`SUMMARY:${props.fallbackText}`}
        </div>
      ),
    },
    tocSections: [
      {
        id: "sample.toc-widget",
        title: "示例扩展面板",
        placement: "bottom",
        priority: 50,
        render: (ctx) => (
          <div data-sample-toc="true">
            {`headings=${ctx.headings.length};occurrences=${ctx.occurrences.length}`}
          </div>
        ),
      },
    ],
  };

  const release = provideCapabilityService({
    id: "note.editor-extensions",
    version: 1,
    pluginId: "sample_ext_plugin",
    packageKey: undefined,
    service: {
      loadExtensionPack: async () => pack,
    } satisfies NoteEditorExtensionProvider,
    available: () => true,
  });
  cleanups.push(release);

  const renderWorkspace = () => (
    <NotesProvider gateway={browserNotesGateway}>
      <Suspense fallback={null}>
        <CoreNoteWorkspace initialPageId={created.page.id} />
      </Suspense>
    </NotesProvider>
  );

  await act(async () => {
    root.render(renderWorkspace());
  });

  // Wait for lazy RetainedNoteEditors, BlockEditor, capability pack, and TOC panel to mount.
  await vi.waitFor(() => {
    expect(host.querySelector('.bn-editor[contenteditable="true"]')).not.toBeNull();
    expect(host.querySelector('[data-sample-inline="true"]')?.textContent).toBe("TOKEN:[T1]");
    expect(host.querySelector('[data-sample-block="true"]')?.textContent).toBe("SUMMARY:汇总快照内容");
  }, { timeout: 8000 });

  // Verify native TOC panel displays headings and the injected generic TOC section.
  const tocPanel = document.querySelector<HTMLElement>(".block-editor-toc-panel");
  expect(tocPanel).not.toBeNull();
  const tocHeadings = [...document.querySelectorAll<HTMLButtonElement>("[data-toc-heading-id]")];
  expect(tocHeadings.map((btn) => btn.textContent)).toEqual(["Alpha Overview", "Summary Section"]);
  expect(document.querySelector('[data-toc-section-id="sample.toc-widget"]')).not.toBeNull();
  expect(document.querySelector('[data-sample-toc="true"]')?.textContent).toBe("headings=2;occurrences=2");

  // Verify TOC collapse and expand interaction.
  const collapseBtn = document.querySelector<HTMLButtonElement>('[data-toc-toggle="true"]')!;
  await act(async () => collapseBtn.click());
  expect(document.querySelector(".block-editor-toc-panel")).toBeNull();
  const expandBtn = document.querySelector<HTMLButtonElement>('[data-toc-toggle="true"]')!;
  await act(async () => expandBtn.click());
  expect(document.querySelector(".block-editor-toc-panel")).not.toBeNull();

  // Unload / disable the capability provider mid-session.
  await act(async () => {
    release();
  });
  await settle();

  expect(host.querySelector('[data-sample-inline="true"]')).toBeNull();
  expect(host.querySelector('[data-sample-block="true"]')).toBeNull();
  const degradedInline = host.querySelector<HTMLElement>(
    '[data-inline-extension-id="sample.inline-token"][data-extension-status="unavailable"]',
  );
  const degradedBlock = host.querySelector<HTMLElement>(
    '[data-extension-id="sample.summary-block"][data-extension-status="unavailable"]',
  );
  expect(degradedInline).not.toBeNull();
  expect(degradedInline?.textContent).toContain("[T1]");
  expect(degradedBlock).not.toBeNull();
  expect(degradedBlock?.textContent).toContain("不可用");
  expect(degradedBlock?.textContent).toContain("汇总快照内容");
  // Injected TOC section removes cleanly while native TOC headings remain intact.
  expect(document.querySelector('[data-toc-section-id="sample.toc-widget"]')).toBeNull();
  expect([...document.querySelectorAll("[data-toc-heading-id]")].map((el) => el.textContent)).toEqual([
    "Alpha Overview",
    "Summary Section",
  ]);

  // Edit surrounding document while provider is unavailable via a real ProseMirror clipboard paste transaction
  // and save via Core HBS shortcut (Ctrl/Meta+S).
  const editorEl = host.querySelector<HTMLElement>('.bn-editor[contenteditable="true"]')!;
  const headingText = host.querySelector<HTMLElement>('[data-id="h1"] .bn-inline-content')!;
  expect(headingText).not.toBeNull();
  const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(pasteEvent, "clipboardData", {
    value: {
      types: ["text/plain"],
      getData: (mime: string) => (mime === "text/plain" ? " [edited while degraded]" : ""),
    },
  });
  await act(async () => {
    editorEl.focus();
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(headingText);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    }
    editorEl.dispatchEvent(pasteEvent);
  });
  await vi.waitFor(() => {
    expect(host.querySelector(".note-save-state.dirty")).not.toBeNull();
  }, { timeout: 5000 });
  const saveKey = new KeyboardEvent("keydown", { key: "s", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true });
  await act(async () => {
    editorEl.dispatchEvent(saveKey);
  });
  await vi.waitFor(async () => {
    const loaded = await browserNotesGateway.loadDocument(created.page.id);
    expect(JSON.stringify(loaded.document.blocks)).toContain("[edited while degraded]");
  }, { timeout: 5000 });

  // Also test saving a real document change through CoreNoteWorkspace while provider stays absent:
  // load current snapshot and verify extension payloads are untouched, then unmount and remount to verify reload persistence.
  const savedAfterUnload = await browserNotesGateway.loadDocument(created.page.id);
  expect(savedAfterUnload.document.blocks.find((b) => b.id === "p1")?.content).toEqual({
    kind: "inline",
    items: [
      { type: "text", text: "Leading prose ", styles: [] },
      {
        type: "inlineExtension",
        extensionId: "sample.inline-token",
        extensionLabel: "示例行内标记",
        payloadJson: "{\"token\":\"alpha-1\"}",
        fallbackText: "[T1]",
      },
      { type: "text", text: " trailing prose", styles: [] },
    ],
  });
  expect(savedAfterUnload.document.blocks.find((b) => b.id === "b1")?.content).toEqual({
    kind: "extension",
    extensionId: "sample.summary-block",
    extensionLabel: "示例汇总块",
    payloadJson: "{\"items\":[\"a\",\"b\"]}",
    fallbackText: "汇总快照内容",
  });

  // Unmount and remount with capability still absent to simulate cold reopen with disabled plugin.
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => {
    root.render(renderWorkspace());
  });

  await vi.waitFor(() => {
    expect(host.querySelector('.bn-editor[contenteditable="true"]')).not.toBeNull();
    expect(host.textContent).toContain("[edited while degraded]");
    expect(
      host.querySelector('[data-inline-extension-id="sample.inline-token"][data-extension-status="unavailable"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-extension-id="sample.summary-block"][data-extension-status="unavailable"]'),
    ).not.toBeNull();
  }, { timeout: 8000 });
  expect(notifications.error).not.toHaveBeenCalled();
}, 15_000);

it("keeps neutral loading state during deferred capability activation and settles to degraded fallback when no provider registers", async () => {
  const created = await browserNotesGateway.createPage({ title: "Deferred Extension Note" });
  await browserNotesGateway.saveDocument({
    document: {
      schemaVersion: 1,
      pageId: created.page.id,
      title: created.page.title,
      blocks: buildSampleBlocks("Deferred"),
    },
    expectedRevision: created.page.revision,
  });

  let activating = true;
  const releaseChecker = registerCapabilityActivationChecker(
    (capabilityId) => capabilityId === "note.editor-extensions" && activating,
  );
  cleanups.push(releaseChecker);

  await act(async () => {
    root.render(
      <NotesProvider gateway={browserNotesGateway}>
        <Suspense fallback={null}>
          <CoreNoteWorkspace initialPageId={created.page.id} />
        </Suspense>
      </NotesProvider>,
    );
  });

  await vi.waitFor(() => {
    expect(host.querySelector('.bn-editor[contenteditable="true"]')).not.toBeNull();
    expect(host.querySelectorAll('[data-extension-status="loading"]').length).toBeGreaterThanOrEqual(2);
  }, { timeout: 8000 });
  expect(host.querySelector('[data-extension-status="unavailable"]')).toBeNull();
  expect(host.textContent).not.toContain("插件未启用");

  activating = false;
  await act(async () => {
    notifyCapabilityAvailabilityChanged();
  });
  await settle();

  expect(host.querySelector('[data-extension-status="loading"]')).toBeNull();
  expect(
    host.querySelector('[data-inline-extension-id="sample.inline-token"][data-extension-status="unavailable"]'),
  ).not.toBeNull();
  expect(
    host.querySelector('[data-extension-id="sample.summary-block"][data-extension-status="unavailable"]'),
  ).not.toBeNull();
});

it("routes slash command availability failures and ended capability errors to degraded notice without crashing", async () => {
  const created = await browserNotesGateway.createPage({ title: "Command Failure Note" });
  await browserNotesGateway.saveDocument({
    document: {
      schemaVersion: 1,
      pageId: created.page.id,
      title: created.page.title,
      blocks: [
        {
          id: noteBlockId("p1"),
          type: "paragraph",
          props: {},
          children: [],
          content: { kind: "inline", items: [{ type: "text", text: "Body ", styles: [] }] },
        },
      ],
    },
    expectedRevision: created.page.revision,
  });

  const endedError = new CapabilityServiceError(
    "plugin_capability_ended",
    "note.editor-extensions",
    "sample_ext_plugin",
  );
  const pack: NoteEditorExtensionPack = {
    packId: "sample_cmd_pack",
    slashCommands: [
      {
        id: "sample.gated-cmd",
        title: "受限示例命令",
        aliases: ["samplegated"],
        priority: 200,
        isAvailable: () => ({
          available: false,
          notice: {
            extensionId: "sample.gated-cmd",
            kind: "command",
            title: "受限示例命令",
            message: "示例命令当前不可用",
            reason: "command_unavailable",
          },
        }),
        onExecute: vi.fn(),
      },
      {
        id: "sample.ended-cmd",
        title: "失效示例命令",
        aliases: ["sampleended"],
        priority: 199,
        onExecute: async () => {
          throw endedError;
        },
      },
    ],
  };

  const release = provideCapabilityService({
    id: "note.editor-extensions",
    version: 1,
    pluginId: "sample_ext_plugin",
    packageKey: undefined,
    service: {
      loadExtensionPack: async () => pack,
    } satisfies NoteEditorExtensionProvider,
    available: () => true,
  });
  cleanups.push(release);

  let editorInstance: NoteEditorInstance | undefined;
  await act(async () => {
    root.render(
      <NotesProvider gateway={browserNotesGateway}>
        <NoteEditor
          document={{
            schemaVersion: 1,
            pageId: created.page.id,
            title: created.page.title,
            blocks: [
              {
                id: noteBlockId("p1"),
                type: "paragraph",
                props: {},
                children: [],
                content: { kind: "inline", items: [{ type: "text", text: "Body ", styles: [] }] },
              },
            ],
          }}
          onEditorReady={(inst) => { editorInstance = inst; }}
          onChange={() => undefined}
        />
      </NotesProvider>,
    );
  });

  await vi.waitFor(() => {
    expect(editorInstance).toBeDefined();
    expect(host.querySelector('.bn-editor[contenteditable="true"]')).not.toBeNull();
  }, { timeout: 8000 });
  await settle();

  const openSlashMenu = async () => {
    await act(async () => {
      editorInstance!.setTextCursorPosition("p1", "end");
      editorInstance!.getExtension(SuggestionMenu)!.openSuggestionMenu("/");
    });
    await settle();
  };
  await openSlashMenu();

  await vi.waitFor(() => {
    const items = [...document.querySelectorAll('[role="option"]')];
    expect(items.some((el) => el.textContent?.includes("受限示例命令"))).toBe(true);
    expect(items.some((el) => el.textContent?.includes("失效示例命令"))).toBe(true);
  }, { timeout: 5000 });

  const gatedItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes("受限示例命令"),
  )!;
  await act(async () => {
    gatedItem.click();
  });
  expect(notifications.warning).toHaveBeenCalledWith(
    "示例命令当前不可用",
    expect.objectContaining({ id: "note-extension-unavailable:sample.gated-cmd" }),
  );

  // Open slash menu again and trigger async CapabilityServiceError command.
  await openSlashMenu();
  await vi.waitFor(() => {
    const items = [...document.querySelectorAll('[role="option"]')];
    expect(items.some((el) => el.textContent?.includes("失效示例命令"))).toBe(true);
  }, { timeout: 5000 });

  const endedItem = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) =>
    el.textContent?.includes("失效示例命令"),
  )!;
  await act(async () => {
    endedItem.click();
  });
  await settle();
  expect(notifications.warning).toHaveBeenCalledWith(
    expect.stringContaining("不可用"),
    expect.objectContaining({ id: "note-extension-unavailable:sample.ended-cmd" }),
  );
  expect(host.querySelector('[data-extension-id]')).toBeNull();
});
