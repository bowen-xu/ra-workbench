// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BlockNoteEditor } from "@blocknote/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeNoteDocument,
  notePageId,
  type NoteBlockId,
  type NoteDocumentV1,
} from "@research-assistant/core/notes";
import type {
  NoteEditorExtensionPack,
  NoteEditorExtensionProvider,
  NoteExtensionEditorHandle,
  NoteExtensionNodeOccurrence,
  NoteExtensionUnavailableNotice,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { getAppRuntime, selectAppRuntime, type AppRuntime } from "../../runtime/appRuntime";
import {
  CapabilityServiceError,
  notifyCapabilityAvailabilityChanged,
  provideCapabilityService,
  registerCapabilityActivationChecker,
} from "../../runtime/plugins/capabilityServices";
import { blockNoteToNoteDocument, noteDocumentToBlockNote } from "../../features/notes/editor/blockNoteAdapter";
import { noteClipboardText } from "../../features/notes/editor/noteClipboardText";
import { noteDocumentToMarkdown } from "../../features/notes/transfer/noteMarkdown";
import { createNotePdfSnapshot } from "../../features/notes/transfer/notePdfSnapshot";
import { baseBlockEditorSchema } from "./baseSchema";
import { NoteEditorExtensionsProvider } from "./NoteEditorExtensionsContext";
import { NoteEditorSurface } from "./NoteEditorSurface";
import { collectExtensionOccurrences } from "./noteEditorExtensions";
import { noteSurfaceSlashItems } from "./noteEmbedCommands";

const notifications = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() }));
vi.mock("../../services/notifications", () => ({ notify: notifications }));

let host: HTMLDivElement;
let root: Root;
let previousRuntime: AppRuntime;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  previousRuntime = getAppRuntime();
  selectAppRuntime({ mode: "browser", storage: previousRuntime.storage, gateways: {}, dispose() {} });
  notifications.warning.mockReset();
  notifications.error.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  selectAppRuntime(previousRuntime);
  vi.unstubAllGlobals();
});

function createEditor(initialContent?: readonly Record<string, unknown>[]) {
  return BlockNoteEditor.create({
    schema: baseBlockEditorSchema,
    ...(initialContent ? { initialContent } : {}),
  }) as unknown as typeof baseBlockEditorSchema.BlockNoteEditor;
}

const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
};

describe("NoteEditorSurface generic extensions & degraded fallback", () => {
  it("renders inline and block extensions from capability provider and degrades cleanly on unload", async () => {
    const receivedProps: { documentId?: string | undefined; readOnly?: boolean; occurrenceIndex?: number; count?: number }[] = [];
    const pack: NoteEditorExtensionPack = {
      packId: "sample_ext_pack",
      inlineRenderers: {
        "sample.inline-token": (props) => {
          receivedProps.push({
            documentId: props.documentId,
            readOnly: props.readOnly,
            occurrenceIndex: props.occurrenceIndex,
            count: props.occurrences.length,
          });
          return <span data-sample-inline="true">{`[TOKEN:${props.occurrenceIndex}:${props.fallbackText}]`}</span>;
        },
      },
      blockRenderers: {
        "sample.summary-block": (props) => (
          <div data-sample-block="true">{`SUMMARY(${props.occurrenceIndex}/${props.occurrences.length}):${props.fallbackText}`}</div>
        ),
      },
    };
    const provider: NoteEditorExtensionProvider = {
      loadExtensionPack: async () => pack,
    };
    const release = provideCapabilityService({
      id: "note.editor-extensions",
      version: 1,
      pluginId: "sample_ext_plugin",
      packageKey: undefined,
      service: provider,
      available: () => true,
    });

    const editor = createEditor([
      {
        id: "p1",
        type: "paragraph",
        content: [
          { type: "text", text: "Alpha ", styles: {} },
          {
            type: "inlineExtension",
            props: {
              extensionId: "sample.inline-token",
              extensionLabel: "示例行内标记",
              payloadJson: "{\"key\":\"a\"}",
              fallbackText: "A",
            },
          },
        ],
      },
      {
        id: "b1",
        type: "extensionBlock",
        props: {
          extensionId: "sample.summary-block",
          extensionLabel: "示例汇总块",
          payloadJson: "{}",
          fallbackText: "汇总快照",
        },
      },
    ]);

    await act(async () => {
      root.render(<NoteEditorSurface editor={editor} documentId="note-42" extensions toc={false} onChange={() => undefined} />);
    });
    await settle();

    expect(host.querySelector('[data-sample-inline="true"]')?.textContent).toBe("[TOKEN:0:A]");
    expect(host.querySelector('[data-sample-block="true"]')?.textContent).toBe("SUMMARY(1/2):汇总快照");
    expect(receivedProps.at(-1)).toEqual({
      documentId: "note-42",
      readOnly: false,
      occurrenceIndex: 0,
      count: 2,
    });

    // Unloading the capability mid-session triggers generic unavailable degraded UI while preserving stored data.
    await act(async () => {
      release();
    });
    await settle();

    expect(host.querySelector('[data-sample-inline="true"]')).toBeNull();
    const degradedInline = host.querySelector('[data-inline-extension-id="sample.inline-token"][data-extension-status="unavailable"]');
    const degradedBlock = host.querySelector('[data-extension-id="sample.summary-block"][data-extension-status="unavailable"]');
    expect(degradedInline?.textContent).toContain("A");
    expect(degradedBlock?.textContent).toContain("不可用");
    expect(degradedBlock?.textContent).toContain("汇总快照");

    const roundTrip = blockNoteToNoteDocument(notePageId("note-42"), editor.document);
    expect(roundTrip.blocks[0]?.content).toEqual({
      kind: "inline",
      items: [
        { type: "text", text: "Alpha ", styles: [] },
        {
          type: "inlineExtension",
          extensionId: "sample.inline-token",
          extensionLabel: "示例行内标记",
          payloadJson: "{\"key\":\"a\"}",
          fallbackText: "A",
        },
      ],
    });
    expect(roundTrip.blocks[1]?.content).toEqual({
      kind: "extension",
      extensionId: "sample.summary-block",
      extensionLabel: "示例汇总块",
      payloadJson: "{}",
      fallbackText: "汇总快照",
    });
  });

  it("shows neutral loading state while loadExtensionPack settles and avoids flashing unavailable warnings", async () => {
    let resolvePack!: (pack: NoteEditorExtensionPack) => void;
    const release = provideCapabilityService({
      id: "note.editor-extensions",
      version: 1,
      pluginId: "sample_ext_plugin",
      packageKey: undefined,
      service: {
        loadExtensionPack: () => new Promise<NoteEditorExtensionPack>((resolve) => {
          resolvePack = resolve;
        }),
      } satisfies NoteEditorExtensionProvider,
      available: () => true,
    });

    try {
      const editor = createEditor([
        {
          id: "p1",
          type: "paragraph",
          content: [{
            type: "inlineExtension",
            props: {
              extensionId: "sample.inline-token",
              extensionLabel: "示例标记",
              payloadJson: "{}",
              fallbackText: "Token",
            },
          }],
        },
        {
          id: "b1",
          type: "extensionBlock",
          props: {
            extensionId: "sample.summary-block",
            extensionLabel: "示例块",
            payloadJson: "{}",
            fallbackText: "Fallback",
          },
        },
      ]);

      await act(async () => {
        root.render(<NoteEditorSurface editor={editor} documentId="note-1" extensions toc={false} onChange={() => undefined} />);
      });

      expect(host.querySelector('[data-extension-status="loading"]')).not.toBeNull();
      expect(host.querySelector('[data-extension-status="unavailable"]')).toBeNull();
      expect(host.textContent).not.toContain("插件未启用");

      await act(async () => {
        resolvePack({
          packId: "sample",
          inlineRenderers: {
            "sample.inline-token": ({ fallbackText }) => <span data-loaded="inline">{fallbackText}</span>,
          },
          blockRenderers: {
            "sample.summary-block": ({ fallbackText }) => <div data-loaded="block">{fallbackText}</div>,
          },
        });
      });
      await settle();

      expect(host.querySelector('[data-loaded="inline"]')?.textContent).toBe("Token");
      expect(host.querySelector('[data-loaded="block"]')?.textContent).toBe("Fallback");
    } finally {
      release();
    }
  });

  it("stays in neutral loading state during deferred capability activation and settles to provider_unavailable if none registers", async () => {
    let activating = true;
    const releaseChecker = registerCapabilityActivationChecker(capId => capId === "note.editor-extensions" && activating);
    try {
      const editor = createEditor([
        {
          id: "b1",
          type: "extensionBlock",
          props: {
            extensionId: "sample.summary-block",
            extensionLabel: "延迟扩展块",
            payloadJson: "{}",
            fallbackText: "DeferredFallback",
          },
        },
      ]);

      await act(async () => {
        root.render(<NoteEditorSurface editor={editor} documentId="note-lazy" extensions toc={false} onChange={() => undefined} />);
      });

      expect(host.querySelector('[data-extension-status="loading"]')).not.toBeNull();
      expect(host.querySelector('[data-extension-status="unavailable"]')).toBeNull();

      activating = false;
      await act(async () => {
        notifyCapabilityAvailabilityChanged();
      });
      await settle();

      expect(host.querySelector('[data-extension-status="loading"]')).toBeNull();
      const degraded = host.querySelector('[data-extension-id="sample.summary-block"][data-extension-status="unavailable"]');
      expect(degraded).not.toBeNull();
      expect(degraded?.textContent).toContain("DeferredFallback");
    } finally {
      releaseChecker();
    }
  });

  it("bumps providerRevision on service.subscribe notifications without resetting status to loading or reloading packs", async () => {
    let listener: (() => void) | undefined;
    let label = "v1";
    const loadExtensionPack = vi.fn(async (): Promise<NoteEditorExtensionPack> => ({
      packId: "sub_pack",
      inlineRenderers: {
        "sample.inline-token": () => <span data-sub-value="true">{label}</span>,
      },
    }));
    const release = provideCapabilityService({
      id: "note.editor-extensions",
      version: 1,
      pluginId: "sample_ext_plugin",
      packageKey: undefined,
      service: {
        loadExtensionPack,
        subscribe: async (cb: () => void) => {
          listener = cb;
          return () => { listener = undefined; };
        },
      } satisfies NoteEditorExtensionProvider,
      available: () => true,
    });

    try {
      const editor = createEditor([
        {
          id: "p1",
          type: "paragraph",
          content: [{
            type: "inlineExtension",
            props: {
              extensionId: "sample.inline-token",
              extensionLabel: "示例",
              payloadJson: "{}",
              fallbackText: "Fallback",
            },
          }],
        },
      ]);

      await act(async () => {
        root.render(<NoteEditorSurface editor={editor} documentId="note-sub" extensions toc={false} onChange={() => undefined} />);
      });
      await settle();

      expect(loadExtensionPack).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-sub-value="true"]')?.textContent).toBe("v1");

      label = "v2";
      await act(async () => {
        listener?.();
      });
      await settle();

      expect(loadExtensionPack).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-extension-status="loading"]')).toBeNull();
      expect(host.querySelector('[data-sub-value="true"]')?.textContent).toBe("v2");
    } finally {
      release();
    }
  });

  it("supports custom unavailable notice injection and isolates render errors with ErrorBoundary", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const notices: NoteExtensionUnavailableNotice[] = [];
    const throwingPack: NoteEditorExtensionPack = {
      packId: "broken_pack",
      inlineRenderers: {
        "sample.throwing-inline": () => {
          throw new Error("boom_inline");
        },
      },
      blockRenderers: {
        "sample.throwing-block": () => {
          throw new Error("boom_block");
        },
      },
    };

    const editor = createEditor([
      {
        id: "p1",
        type: "paragraph",
        content: [{
          type: "inlineExtension",
          props: {
            extensionId: "sample.throwing-inline",
            extensionLabel: "故障行内",
            payloadJson: "{}",
            fallbackText: "InlineFallback",
          },
        }],
      },
      {
        id: "b1",
        type: "extensionBlock",
        props: {
          extensionId: "sample.missing-block",
          extensionLabel: "缺失块",
          payloadJson: "{}",
          fallbackText: "MissingFallback",
        },
      },
      {
        id: "b2",
        type: "extensionBlock",
        props: {
          extensionId: "sample.throwing-block",
          extensionLabel: "故障块",
          payloadJson: "{}",
          fallbackText: "BlockFallback",
        },
      },
    ]);

    await act(async () => {
      root.render(
        <NoteEditorExtensionsProvider
          extensionPacks={[throwingPack]}
          renderUnavailableExtension={(notice) => {
            notices.push(notice);
            return <span data-custom-notice={notice.reason}>{`${notice.title}:${notice.reason}`}</span>;
          }}
        >
          <NoteEditorSurface editor={editor} extensions={false} toc={false} onChange={() => undefined} />
        </NoteEditorExtensionsProvider>,
      );
    });

    expect(host.querySelectorAll('[data-custom-notice="render_failed"]')).toHaveLength(2);
    expect(host.querySelector('[data-custom-notice="provider_unavailable"]')?.textContent).toBe("缺失块:provider_unavailable");
    expect(new Set(notices.map(n => `${n.extensionId}:${n.reason}`))).toEqual(new Set([
      "sample.throwing-inline:render_failed",
      "sample.missing-block:provider_unavailable",
      "sample.throwing-block:render_failed",
    ]));
    consoleError.mockRestore();
  });

  it("synchronously re-indexes occurrences when inline or block extensions are added, moved, or removed", async () => {
    const capturedByBlock = new Map<string, readonly NoteExtensionNodeOccurrence[]>();
    const pack: NoteEditorExtensionPack = {
      packId: "sync_pack",
      inlineRenderers: {
        "sample.inline-token": ({ blockId, occurrenceIndex, occurrences }) => {
          capturedByBlock.set(`${blockId}:${occurrenceIndex}`, occurrences);
          return <span data-occ-badge={occurrenceIndex}>{`#${occurrenceIndex + 1}`}</span>;
        },
      },
      blockRenderers: {
        "sample.summary-block": ({ occurrences }) => (
          <div data-summary-count={occurrences.filter(o => o.kind === "inline").length}>
            {occurrences.filter(o => o.kind === "inline").map(o => `#${o.orderIndex + 1}:${o.fallbackText}`).join(",")}
          </div>
        ),
      },
    };

    const editor = createEditor([
      {
        id: "p1",
        type: "paragraph",
        content: [
          { type: "inlineExtension", props: { extensionId: "sample.inline-token", extensionLabel: "T", payloadJson: "{\"id\":1}", fallbackText: "One" } },
          { type: "text", text: " and ", styles: {} },
          { type: "inlineExtension", props: { extensionId: "sample.inline-token", extensionLabel: "T", payloadJson: "{\"id\":2}", fallbackText: "Two" } },
        ],
      },
      {
        id: "b1",
        type: "extensionBlock",
        props: { extensionId: "sample.summary-block", extensionLabel: "S", payloadJson: "{}", fallbackText: "Summary" },
      },
    ]);

    await act(async () => {
      root.render(
        <NoteEditorSurface editor={editor} extensions={false} toc={false} extensionPacks={[pack]} onChange={() => undefined} />,
      );
    });

    expect([...host.querySelectorAll("[data-occ-badge]")].map(el => el.textContent)).toEqual(["#1", "#2"]);
    expect(host.querySelector("[data-summary-count]")?.textContent).toBe("#1:One,#2:Two");

    // Add a third inline node in a new paragraph above p1; indices must update synchronously.
    await act(async () => {
      editor.insertBlocks([{
        id: "p0",
        type: "paragraph",
        content: [
          { type: "inlineExtension", props: { extensionId: "sample.inline-token", extensionLabel: "T", payloadJson: "{\"id\":0}", fallbackText: "Zero" } },
        ],
      }], "p1", "before");
    });

    expect([...host.querySelectorAll("[data-occ-badge]")].map(el => el.textContent)).toEqual(["#1", "#2", "#3"]);
    expect(host.querySelector("[data-summary-count]")?.textContent).toBe("#1:Zero,#2:One,#3:Two");

    // Delete p0 and verify indices revert synchronously.
    await act(async () => {
      editor.removeBlocks(["p0"]);
    });
    expect([...host.querySelectorAll("[data-occ-badge]")].map(el => el.textContent)).toEqual(["#1", "#2"]);
    expect(collectExtensionOccurrences(editor.document)).toHaveLength(3);
  });

  it("captures cursor before async modal, preserves mid-paragraph anchorPos with blockId, aborts on document switch or deleted block, and routes command failures", async () => {
    let pendingHandle: NoteExtensionEditorHandle | undefined;
    const onUnavailable = vi.fn();
    const pack: NoteEditorExtensionPack = {
      packId: "cmd_pack",
      slashCommands: [
        {
          id: "sample.async-insert",
          title: "插入示例标记",
          priority: 150,
          onExecute: (handle) => {
            pendingHandle = handle;
          },
        },
        {
          id: "sample.gated",
          title: "受限命令",
          isAvailable: () => ({
            available: false,
            notice: { extensionId: "sample.gated", kind: "command", title: "受限命令", message: "当前不可用", reason: "command_unavailable" },
          }),
          onExecute: vi.fn(),
        },
        {
          id: "sample.ended",
          title: "已停用命令",
          onExecute: async () => {
            throw new CapabilityServiceError("plugin_capability_ended", "note.editor-extensions", "sample_ext_plugin");
          },
        },
      ],
    };

    const editor = createEditor([
      { id: "p1", type: "paragraph", content: "Hello world" },
      { id: "p2", type: "paragraph", content: "Second" },
    ]);
    editor.setTextCursorPosition("p1", "end");

    const { buildExtensionSlashItems } = await import("./noteEditorExtensions");
    let currentDocId = "note-1";
    const slashItems = buildExtensionSlashItems({
      packs: [pack],
      editor: editor as unknown as Parameters<typeof buildExtensionSlashItems>[0]["editor"],
      getDocumentId: () => currentDocId,
      isReadOnly: () => false,
      isMounted: () => true,
      onCommandUnavailable: onUnavailable,
    });

    // 1. Gated command invokes onCommandUnavailable and skips onExecute.
    slashItems.find(item => item.title === "受限命令")!.onItemClick();
    expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({
      extensionId: "sample.gated",
      reason: "command_unavailable",
    }));

    // 2. Async rejection (capability ended) routes to onCommandUnavailable with provider_unavailable.
    slashItems.find(item => item.title === "已停用命令")!.onItemClick();
    await settle();
    expect(onUnavailable).toHaveBeenCalledWith(expect.objectContaining({
      extensionId: "sample.ended",
      reason: "provider_unavailable",
    }));

    // 3. Mid-paragraph cursor capture preserves anchorPos even when options.blockId matches captured block.
    let p1Start = 0;
    editor.prosemirrorView.state.doc.descendants((node, pos) => {
      if (node.attrs?.id === "p1") {
        p1Start = pos + 2;
        return false;
      }
      return true;
    });
    editor.transact(tr => tr.setSelection(TextSelection.create(tr.doc, p1Start + 5)));
    slashItems.find(item => item.title === "插入示例标记")!.onItemClick();
    // Simulate focus moving away while modal is open (cursor moved to p2).
    editor.setTextCursorPosition("p2", "start");
    pendingHandle!.insertInlineExtension({
      extensionId: "sample.inline-token",
      extensionLabel: "示例标记",
      payloadJson: "{\"id\":9}",
      fallbackText: "[9]",
    }, { blockId: "p1", appendSpace: false });

    const p1Items = editor.getBlock("p1")?.content as readonly { readonly type: string; readonly text?: string; readonly props?: { readonly fallbackText?: string } }[];
    expect(p1Items[0]?.text).toBe("Hello");
    expect(p1Items[1]?.type).toBe("inlineExtension");
    expect(p1Items[1]?.props?.fallbackText).toBe("[9]");
    expect(p1Items[2]?.text).toBe(" world");
    expect(JSON.stringify(editor.getBlock("p2")?.content)).not.toContain("sample.inline-token");

    // 4. Switching document before async resolution aborts cleanly without stray write.
    editor.setTextCursorPosition("p1", "end");
    slashItems.find(item => item.title === "插入示例标记")!.onItemClick();
    currentDocId = "note-2";
    pendingHandle!.insertInlineExtension({
      extensionId: "sample.inline-token",
      extensionLabel: "示例标记",
      payloadJson: "{\"id\":10}",
      fallbackText: "[10]",
    });
    expect(JSON.stringify(editor.getBlock("p1")?.content)).not.toContain("[10]");

    // 5. Deleting target block before resolution aborts cleanly without stray write.
    currentDocId = "note-2";
    editor.setTextCursorPosition("p2", "end");
    slashItems.find(item => item.title === "插入示例标记")!.onItemClick();
    editor.removeBlocks(["p2"]);
    pendingHandle!.insertBlockExtension({
      extensionId: "sample.summary-block",
      extensionLabel: "示例块",
      payloadJson: "{}",
      fallbackText: "Summary",
    });
    expect(editor.document.some(b => b.type === "extensionBlock")).toBe(false);

    // 6. Verify noteSurfaceSlashItems merges extensionItems by priority.
    const merged = await noteSurfaceSlashItems({
      editor,
      query: "",
      embeds: false,
      additional: [],
      extensionItems: slashItems,
      onChooseEmbed: vi.fn(),
    });
    expect(merged.some(item => item.title === "插入示例标记")).toBe(true);
  });

  it("preserves inline and block extensions across clipboard text, markdown export, and PDF snapshot", () => {
    const doc: NoteDocumentV1 = decodeNoteDocument({
      schemaVersion: 1,
      pageId: notePageId("note-export"),
      blocks: [
        {
          id: "b1" as NoteBlockId,
          type: "paragraph",
          props: {},
          content: {
            kind: "inline",
            items: [
              { type: "text", text: "See ", styles: [] },
              {
                type: "inlineExtension",
                extensionId: "sample.inline-token",
                extensionLabel: "示例标记",
                payloadJson: "{\"n\":1}",
                fallbackText: "[1]",
              },
            ],
          },
          children: [],
        },
        {
          id: "b2" as NoteBlockId,
          type: "extensionBlock",
          props: {},
          content: {
            kind: "extension",
            extensionId: "sample.summary-block",
            extensionLabel: "示例汇总块",
            payloadJson: "{\"count\":1}",
            fallbackText: "1. Alpha Summary",
          },
          children: [],
        },
      ],
    });

    const md = noteDocumentToMarkdown(doc);
    expect(md).toContain("See \\[1\\]");
    expect(md).toContain("1. Alpha Summary");

    const editor = createEditor(noteDocumentToBlockNote(doc, baseBlockEditorSchema.blockSchema) as readonly Record<string, unknown>[]);
    const pmDoc = editor.prosemirrorView.state.doc;
    expect(noteClipboardText(pmDoc.slice(0, pmDoc.content.size))).toBe("See [1]\n\n1. Alpha Summary");

    const pdfSource = document.createElement("div");
    pdfSource.className = "bn-editor";
    pdfSource.innerHTML = [
      '<div class="block-editor-toc-panel">TOC</div>',
      '<button data-toc-toggle="true">目录</button>',
      '<p>Body <span data-inline-content-type="inlineExtension"><button type="button"><span>[1]</span></button></span></p>',
    ].join("");
    vi.spyOn(pdfSource, "getBoundingClientRect").mockReturnValue({ width: 600 } as DOMRect);
    const snapshot = createNotePdfSnapshot(pdfSource, "Export Title");
    expect(snapshot.querySelector(".block-editor-toc-panel")).toBeNull();
    expect(snapshot.querySelector("[data-toc-toggle]")).toBeNull();
    expect(snapshot.textContent).toContain("Body [1]");
  });
});
