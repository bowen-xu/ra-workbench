// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BlockNoteEditor } from "@blocknote/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  NoteEditorExtensionPack,
  NoteExtensionEditorHandle,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { getAppRuntime, selectAppRuntime, type AppRuntime } from "../../runtime/appRuntime";
import { baseBlockEditorSchema } from "./baseSchema";
import { NoteEditorSurface } from "./NoteEditorSurface";
import { buildExtensionSlashItems } from "./noteEditorExtensions";

let host: HTMLDivElement;
let root: Root;
let previousRuntime: AppRuntime;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  previousRuntime = getAppRuntime();
  selectAppRuntime({ mode: "browser", storage: previousRuntime.storage, gateways: {}, dispose() {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  selectAppRuntime(previousRuntime);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createEditor(initialContent?: readonly Record<string, unknown>[]) {
  return BlockNoteEditor.create({
    schema: baseBlockEditorSchema,
    ...(initialContent ? { initialContent } : {}),
  }) as unknown as typeof baseBlockEditorSchema.BlockNoteEditor;
}

describe("NoteEditorExtensions & TOC Regression Tests", () => {
  it("aborts async slash insertion if captured block converts to a non-textblock while modal is open", () => {
    let pendingHandle: NoteExtensionEditorHandle | undefined;
    const pack: NoteEditorExtensionPack = {
      packId: "cmd_pack",
      slashCommands: [{
        id: "sample.async",
        title: "异步插入",
        onExecute: (h) => { pendingHandle = h; },
      }],
    };
    const editor = createEditor([
      { id: "p1", type: "paragraph", content: "Target" },
      { id: "p2", type: "paragraph", content: "Other" },
    ]);
    editor.setTextCursorPosition("p1", "end");
    const slashItems = buildExtensionSlashItems({
      packs: [pack],
      editor: editor as unknown as Parameters<typeof buildExtensionSlashItems>[0]["editor"],
      getDocumentId: () => "doc-1",
      isReadOnly: () => false,
      isMounted: () => true,
      onCommandUnavailable: () => undefined,
    });

    slashItems[0]!.onItemClick();
    // Captured block p1 converts in-place to divider (retaining id "p1" without an inline textblock)
    // while selection moves to p2.
    editor.updateBlock("p1", { type: "divider" });
    editor.setTextCursorPosition("p2", "end");
    pendingHandle!.insertInlineExtension({
      extensionId: "sample.inline-token",
      extensionLabel: "示例标记",
      payloadJson: "{}",
      fallbackText: "[T]",
    });

    expect(JSON.stringify(editor.getBlock("p2")?.content)).not.toContain("sample.inline-token");
  });

  it("restores BlockEditorTocPanel synchronously when retained container switches from hidden/inert to active", async () => {
    const editor = createEditor([{ id: "h1", type: "heading", props: { level: 1 }, content: "Tab Heading" }]);
    const renderRetained = (active: boolean) => root.render(
      <div className="retained-note-editor" hidden={!active} inert={!active}>
        <NoteEditorSurface editor={editor} toc onChange={() => undefined} />
      </div>,
    );
    await act(async () => renderRetained(false));
    expect(document.querySelector(".block-editor-toc-panel")).toBeNull();

    // Synchronous act verifies restoration completes on commit without waiting for async MutationObserver ticks.
    act(() => {
      renderRetained(true);
    });
    expect(document.querySelector(".block-editor-toc-panel")).not.toBeNull();
  });
});
