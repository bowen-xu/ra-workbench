// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {EditorView} from "@codemirror/view";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {WorkbenchComposition} from "../workbenchComposition";
import {navigateSource, type SourceNavigationOptions} from "../../core/features/agent/sourceNavigation";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../core/runtime/appRuntime";
import {selectAppStorage} from "../../core/runtime/appStorage";
import {provideCapabilityService} from "../../core/runtime/plugins/capabilityServices";
import {useTextDocuments} from "../../core/components/text-editor/useTextDocuments";
import {textDocumentSources} from "../../core/components/text-editor/textDocumentSources";
import {useSourceNavigationHost} from "./useSourceNavigationHost";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.mock("../../core/services/notifications", () => ({ notify: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const project = "6f1a2c34-5b6d-4e7f-8a9b-0c1d2e3f4a5b";

const text = "第一行标题\n第二行关键结论\n第三行";
let previous: AppRuntime, owner: AppRuntime, host: HTMLDivElement, root: ReturnType<typeof createRoot>, chooseView: ReturnType<typeof vi.fn>;

beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  const memory = new Map<string, string>();
  owner = {mode: "browser", storage: { get length() { return memory.size; }, getItem: key => memory.get(key) ?? null, setItem: (key, value) => { memory.set(key, value); },
    removeItem: key => { memory.delete(key); }, key: index => [...memory.keys()][index] ?? null, clear: () => memory.clear() }, gateways: {}, dispose() {}};
  selectAppRuntime(owner); selectAppStorage(owner.storage);
  chooseView = vi.fn((_view: string, _destination: string | undefined, ready: () => void) => { ready(); return true; });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
// Browsers deliver selectionchange asynchronously. happy-dom dispatches it during
// CodeMirror's own selection update and otherwise re-enters that update.
const preventSynchronousSelection = (event: Event) => event.stopImmediatePropagation();
beforeEach(() => document.addEventListener("selectionchange", preventSynchronousSelection, true));
afterEach(async () => { await act(async () => root.unmount()); host.remove(); selectAppRuntime(previous);
  document.removeEventListener("selectionchange", preventSynchronousSelection, true); });

function Shell() {
  const navigation = useSourceNavigationHost({composition: {} as WorkbenchComposition, chooseView, research: vi.fn(), pdf: vi.fn(), note: vi.fn(),
    projectWorkspace: pluginId => pluginId === "publisher" ? "publisher" : undefined});
  // The Workbench routes a text document's workspace switch through the same navigation.
  const documents = useTextDocuments("publisher", (workspace, ready, cancelled) => chooseView(workspace, undefined, ready, undefined, cancelled));
  return <>{navigation.resourceDialog}{documents.surface}</>;
}
const provide = (pluginId: string, service: Record<string, (...args: never[]) => unknown>) =>
  provideCapabilityService({id: "project.sources", version: 1, pluginId, packageKey: undefined, service, available: () => true});
function postProvider() {
  return {
    listProjects: vi.fn(async () => [{id: project, title: "为什么本地优先的科研工具更适合个人研究者"}]),
    listFiles: vi.fn(async () => [{relativePath: "draft.md", kind: "other"}, {relativePath: "source.md", kind: "other"}]),
    readTextFile: vi.fn(async () => ({content: text, sha256: "a".repeat(64)})),
    writeTextFile: vi.fn(async (_file: {content: string}) => ({sha256: "b".repeat(64)})),
  };
}
function editor(): EditorView { return EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!; }
type Outcome = {ok: true; value: unknown} | {ok: false; reason: unknown};
/** A source link opens its tab through React state and effects, so the promise settles
 * only after those have flushed; each turn lets one batch of work run. */
async function navigate(href: string, options?: SourceNavigationOptions): Promise<Outcome> {
  let outcome!: Promise<Outcome>;
  await act(async () => { outcome = navigateSource(href, options).then(value => ({ok: true as const, value}), reason => ({ok: false as const, reason})); });
  for (let turn = 0; turn < 50; turn++) {
    let settled: Outcome | undefined;
    void outcome.then(value => { settled = value; });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    if (settled) return settled;
  }
  throw new Error("来源导航没有结束");
}
const rejected = (outcome: Outcome) => outcome.ok ? "" : outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);

it("opens a plugin-owned project file in the shared text editor, selects the cited range and saves through its provider", async () => {
  const service = postProvider(); provide("publisher", service);
  await act(async () => root.render(<Shell />));
  const first = await navigate(`source://writings/${project}/draft.md:#line{2-1:2-7}`, {locate: true});
  expect(first.ok ? typeof (first.value as {getAnchorRect: unknown}).getAnchorRect : rejected(first)).toBe("function");
  expect(service.readTextFile).toHaveBeenCalledExactlyOnceWith({projectId: project, relativePath: "draft.md"});
  expect(chooseView).toHaveBeenCalledWith("publisher", undefined, expect.any(Function), undefined, expect.any(Function));
  const view = editor();
  expect(host.querySelector(".text-path-tail")?.textContent).toBe("draft.md");
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("第二行关键结论");
  expect(textDocumentSources.get(`source://writings/${project}/draft.md`)?.owner).toBe("publisher");

  // A later link to the same file reuses the open tab without reading the file again.
  expect(rejected(await navigate(`source://writings/${project}/draft.md:#line{3-1:3-3}`))).toBe("");
  expect(service.readTextFile).toHaveBeenCalledTimes(1);
  expect(host.querySelectorAll(".cm-editor")).toHaveLength(1);
  expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("第三行");

  // Saving goes back to the provider with the hash the file was loaded with, then the
  // hash of the previous write; the editor's review baseline is not the stored file.
  await act(async () => { view.dispatch({changes: {from: view.state.doc.length, insert: "新增"}, userEvent: "input.type"}); });
  const save = () => act(async () => { host.querySelector(".text-editor")!.dispatchEvent(new KeyboardEvent("keydown", {key: "s", metaKey: true, bubbles: true, cancelable: true})); });
  await save();
  expect(service.writeTextFile).toHaveBeenLastCalledWith({projectId: project, relativePath: "draft.md", content: `${text}新增`, expectedSha256: "a".repeat(64)});
  await act(async () => { view.dispatch({changes: {from: view.state.doc.length, insert: "！"}, userEvent: "input.type"}); });
  await save();
  expect(service.writeTextFile).toHaveBeenLastCalledWith({projectId: project, relativePath: "draft.md", content: `${text}新增！`, expectedSha256: "b".repeat(64)});
  expect(service.writeTextFile).toHaveBeenCalledTimes(2);
});

it("opens the provider's workspace for a project link without a locator and opens no text document", async () => {
  const service = postProvider(); provide("publisher", service);
  await act(async () => root.render(<Shell />));
  const outcome = await navigate(`source://writings/${project}`);
  expect(outcome).toEqual({ok: true, value: undefined});
  expect(chooseView).toHaveBeenCalledExactlyOnceWith("publisher", undefined, expect.any(Function), undefined, expect.any(Function));
  expect(service.readTextFile).not.toHaveBeenCalled();
  expect(host.querySelector(".cm-editor")).toBeNull();
});

it("reports a position the file no longer has and keeps the document open", async () => {
  const service = postProvider(); provide("publisher", service);
  await act(async () => root.render(<Shell />));
  expect(rejected(await navigate(`source://writings/${project}/draft.md:#line{9-1:9-2}`, {locate: true}))).toContain("来源行号超出当前文件");
  expect(host.querySelectorAll(".cm-editor")).toHaveLength(1);
});

it("keeps the writing editor route and its message for projects whose provider offers no text files", async () => {
  provide("archive_owner", {listProjects: async () => [{id: "archive-1", title: "稿件"}], listFiles: async () => [{relativePath: "main.tex", kind: "tex"}]});
  await act(async () => root.render(<Shell />));
  expect(rejected(await navigate("source://writings/archive-1/main.tex"))).toContain("plugin_unavailable：editor 未装配");
  expect(host.querySelector(".cm-editor")).toBeNull();
});

it("reports a project that no provider lists", async () => {
  await act(async () => root.render(<Shell />));
  expect(rejected(await navigate(`source://writings/${project}/draft.md`))).toContain("找不到文件对象");
});

it("delegates visual project-file navigation to openResource and still opens the text editor for document presentation or fallback", async () => {
  const order: string[] = [];
  chooseView.mockImplementation((view: string, _destination: string | undefined, ready: () => void) => {
    order.push(`view:${view}`);
    ready();
    return true;
  });
  const openResource = vi.fn(async (file: {projectId: string; relativePath: string}) => {
    order.push(`open:${file.projectId}:${file.relativePath}`);
    return file.relativePath === "draft.md";
  });
  const service = {...postProvider(), openResource};
  provide("publisher", service);
  await act(async () => root.render(<Shell />));

  // Default file click (no locator, no document presentation) switches workspace first, then delegates to openResource.
  const visual = await navigate(`source://writings/${project}/draft.md`);
  expect(visual).toEqual({ok: true, value: undefined});
  expect(order).toEqual(["view:publisher", `open:${project}:draft.md`]);
  expect(openResource).toHaveBeenCalledExactlyOnceWith({projectId: project, relativePath: "draft.md"});
  expect(service.readTextFile).not.toHaveBeenCalled();
  expect(host.querySelector(".cm-editor")).toBeNull();

  // Explicit presentation: "document" bypasses openResource and opens the shared text editor.
  const documentOutcome = await navigate(`source://writings/${project}/draft.md`, {presentation: "document"});
  expect(documentOutcome).toEqual({ok: true, value: undefined});
  expect(openResource).toHaveBeenCalledTimes(1);
  expect(service.readTextFile).toHaveBeenCalledExactlyOnceWith({projectId: project, relativePath: "draft.md"});
  expect(host.querySelectorAll(".cm-editor")).toHaveLength(1);

  // Even when the document tab is open, a plain visual click still invokes openResource instead of hijacking to the raw tab.
  const visualAgain = await navigate(`source://writings/${project}/draft.md`);
  expect(visualAgain).toEqual({ok: true, value: undefined});
  expect(openResource).toHaveBeenCalledTimes(2);

  // Returning false from openResource falls back to opening the shared text editor.
  const fallbackOutcome = await navigate(`source://writings/${project}/source.md`);
  expect(fallbackOutcome).toEqual({ok: true, value: undefined});
  expect(openResource).toHaveBeenLastCalledWith({projectId: project, relativePath: "source.md"});
  expect(service.readTextFile).toHaveBeenCalledWith({projectId: project, relativePath: "source.md"});
});
