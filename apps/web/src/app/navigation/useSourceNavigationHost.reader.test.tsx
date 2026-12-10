// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {WorkbenchComposition} from "../workbenchComposition";
import {navigateSource} from "../../core/features/agent/sourceNavigation";
import {useSourceNavigationHost} from "./useSourceNavigationHost";

const resolved = vi.hoisted(() => ({value: undefined as unknown}));
vi.mock("@research-assistant/core/source", async original => ({
  ...await original<typeof import("@research-assistant/core/source")>(),
  resolveSourcePath: async () => ({value: resolved.value}),
}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
let root: ReturnType<typeof createRoot>, node: HTMLDivElement;
let owner: {id: string} | undefined, ready: (() => void) | undefined;
const pdf = vi.fn(), chooseView = vi.fn((_view: string, _destination: unknown, callback: () => void) => {ready = callback; return true;});
function Shell() {
  useSourceNavigationHost({composition: {} as WorkbenchComposition, chooseView,
    domainProvider: role => role === "reader" ? owner : undefined, pdf, research: vi.fn(), note: vi.fn()});
  return null;
}
beforeEach(async () => {
  owner = {id: "foreign_reader"}; ready = undefined;
  resolved.value = {kind: "pdf", item: {id: "record-7", title: "Document"}, attachment: {id: "pdf", contentSha256: "a".repeat(64)}};
  node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => root.render(<Shell/>));
});
afterEach(async () => {await act(async () => root.unmount()); node.remove(); vi.clearAllMocks();});

it("opens a PDF in the registered reader only after navigation has completed", async () => {
  let result!: Promise<unknown>;
  await act(async () => {result = navigateSource("source://library/record-7/pdf");});
  expect(chooseView).toHaveBeenCalledWith("foreign_reader", undefined, expect.any(Function), undefined, expect.any(Function));
  expect(pdf).not.toHaveBeenCalled();
  await act(async () => {ready!(); await result;});
  expect(pdf).toHaveBeenCalledOnce();
  expect(pdf).toHaveBeenCalledWith(expect.objectContaining({sourceId: "record-7", attachmentId: "pdf", pageIndex: 0}));
});

it("rejects an in-flight PDF when its actual reader owner is withdrawn", async () => {
  let result!: Promise<unknown>;
  await act(async () => {result = navigateSource("source://library/record-7/pdf");});
  const rejected = expect(result).rejects.toThrow("plugin_unavailable");
  owner = undefined;
  await act(async () => {root.render(<Shell/>);});
  await rejected;
  await act(async () => ready!());
  expect(pdf).not.toHaveBeenCalled();
});
