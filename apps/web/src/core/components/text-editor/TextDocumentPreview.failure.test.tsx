// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { notify } from "../../services/notifications";
import { TextDocumentPreview } from "./TextDocumentPreview";

vi.mock("../../services/notifications", async (original) => ({
  ...(await original<typeof import("../../services/notifications")>()),
  notify: {...(await original<typeof import("../../services/notifications")>()).notify, error: vi.fn()},
}));
// The real queue with a worker that cannot start: the failure every client then receives.
vi.mock("../../features/agent/markdown/MarkdownRenderScope", async () => {
  const { MarkdownRenderQueue } = await import("../../features/agent/markdown/MarkdownRenderQueue");
  const queue = new MarkdownRenderQueue(() => ({ onmessage: null, onerror: null, onmessageerror: null, terminate() {}, postMessage() { throw new Error("worker unavailable"); } }));
  return { useMarkdownRenderQueue: () => queue };
});

const roots: Root[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); vi.mocked(notify.error).mockClear(); });
const raw = () => document.querySelector<HTMLElement>(".text-document-preview-raw");
async function mount(value: string): Promise<{ container: HTMLDivElement; root: Root }> {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => { root.render(<TextDocumentPreview value={value} label="notes/draft.md" />); });
  return { container, root };
}

it("shows the original text and reports a failed rendering once per mounted view", async () => {
  const first = await mount("# 标题");
  expect(raw()?.textContent).toBe("# 标题");
  expect(vi.mocked(notify.error)).toHaveBeenCalledExactlyOnceWith("AGENT_MARKDOWN_RENDER_FAILED：文档预览排版失败，已显示原始文本。");
  // Later text still reaches the view, but a known-broken view does not repeat its notice.
  await act(async () => { first.root.render(<TextDocumentPreview value="# 修改后" label="notes/draft.md" />); });
  expect(raw()?.textContent).toBe("# 修改后");
  expect(vi.mocked(notify.error)).toHaveBeenCalledTimes(1);
  // Entering the view again is a new attempt and may report again.
  await act(async () => first.root.unmount()); roots.splice(roots.indexOf(first.root), 1); first.container.remove();
  await mount("另一份");
  expect(raw()?.textContent).toBe("另一份");
  expect(vi.mocked(notify.error)).toHaveBeenCalledTimes(2);
});
