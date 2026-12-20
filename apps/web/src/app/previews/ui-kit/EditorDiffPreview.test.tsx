// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorDiffPreview } from "./EditorDiffPreview";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function findTab(tabId: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`.workspace-tab[data-tab-id="${tabId}"]`);
}

it("mounts real WorkspaceTabBar and TextEditor diff controls with interactive resolve and reset", async () => {
  await act(async () => {
    root.render(<EditorDiffPreview />);
  });

  // Real production WorkspaceTabBar states: active pending, inactive pending, clean italic preview
  const mainTab = findTab("ui-kit-diff:main")!;
  const appendixTab = findTab("ui-kit-diff:appendix")!;
  const sourcesTab = findTab("ui-kit-diff:sources")!;

  expect(mainTab.getAttribute("data-active")).toBe("true");
  expect(mainTab.getAttribute("data-pending")).toBe("true");
  expect(mainTab.querySelector("button.workspace-tab-close > span.workspace-tab-pending")).not.toBeNull();

  expect(appendixTab.getAttribute("data-active")).toBe("false");
  expect(appendixTab.getAttribute("data-pending")).toBe("true");
  expect(appendixTab.querySelector("button.workspace-tab-close > span.workspace-tab-pending")).not.toBeNull();

  expect(sourcesTab.getAttribute("data-active")).toBe("false");
  expect(sourcesTab.getAttribute("data-preview")).toBe("true");
  expect(sourcesTab.getAttribute("data-pending")).toBeNull();

  // Real production TextEditor + EditorDiffControls + CodeMirror merge view + inline Undo/Keep pills
  expect(container.querySelector(".text-editor")).not.toBeNull();
  expect(container.querySelector(".cm-editor")).not.toBeNull();
  expect(container.querySelector(".editor-diff-controls")).not.toBeNull();
  expect(container.querySelector('[aria-label="当前变更位置"]')?.textContent).toBe("1/2");
  expect(container.querySelectorAll(".editor-diff-chunk-keep").length).toBe(2);
  expect(container.querySelectorAll(".editor-diff-chunk-undo").length).toBe(2);

  // Navigate to next hunk (1/2 -> 2/2)
  const nextBtn = container.querySelector<HTMLButtonElement>('button[aria-label="下一处变更"]')!;
  await act(async () => nextBtn.click());
  expect(container.querySelector('[aria-label="当前变更位置"]')?.textContent).toBe("2/2");

  // Resolve one chunk via inline Keep button -> 1 hunk left, tab remains pending
  const firstKeep = container.querySelector<HTMLButtonElement>(".editor-diff-chunk-keep")!;
  await act(async () => firstKeep.click());
  expect(container.querySelector('[aria-label="当前变更位置"]')?.textContent).toBe("1/1");
  expect(findTab("ui-kit-diff:main")?.getAttribute("data-pending")).toBe("true");

  // Resolve remaining chunk via Keep all -> diff controls disappear, main.tex pending indicator clears
  const keepAll = container.querySelector<HTMLButtonElement>('button[aria-label="Keep all"]')!;
  await act(async () => keepAll.click());
  expect(container.querySelector(".editor-diff-controls")).toBeNull();
  expect(findTab("ui-kit-diff:main")?.getAttribute("data-pending")).toBeNull();
  expect(findTab("ui-kit-diff:main")?.querySelector(".workspace-tab-pending")).toBeNull();
  // appendix.tex still has pending diff
  expect(findTab("ui-kit-diff:appendix")?.getAttribute("data-pending")).toBe("true");

  // Switch to italic preview tab references.bib and double-click to pin it
  const sourcesButton = sourcesTab.querySelector<HTMLButtonElement>('button[role="tab"]')!;
  await act(async () => sourcesButton.click());
  expect(findTab("ui-kit-diff:sources")?.getAttribute("data-active")).toBe("true");
  expect(findTab("ui-kit-diff:sources")?.getAttribute("data-preview")).toBe("true");
  await act(async () => {
    sourcesButton.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(findTab("ui-kit-diff:sources")?.getAttribute("data-preview")).toBeNull();

  // Click Reset button -> restores all diffs, active main.tex (1/2), and preview state on references.bib
  const resetButton = [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes("重置 Diff 示例"),
  )!;
  await act(async () => resetButton.click());
  expect(findTab("ui-kit-diff:main")?.getAttribute("data-active")).toBe("true");
  expect(findTab("ui-kit-diff:main")?.getAttribute("data-pending")).toBe("true");
  expect(findTab("ui-kit-diff:appendix")?.getAttribute("data-pending")).toBe("true");
  expect(findTab("ui-kit-diff:sources")?.getAttribute("data-preview")).toBe("true");
  expect(container.querySelector('[aria-label="当前变更位置"]')?.textContent).toBe("1/2");
});
