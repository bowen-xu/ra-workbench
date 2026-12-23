// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import type {WorkbenchComposition} from "../workbenchComposition";
import {navigateSource} from "../../core/features/agent/sourceNavigation";
import {sourceDirectory} from "../../core/features/agent/sourceDirectory";
import {sourceLinkHint} from "../../core/features/agent/sourceLinkHint";
import {getAssetDirectoryGateway} from "../../core/services/sourceDomainGateways";
import {parseSourceLink, resolveSourcePath} from "@research-assistant/core/source";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../core/runtime/appRuntime";
import {selectAppStorage} from "../../core/runtime/appStorage";
import {provideCapabilityService} from "../../core/runtime/plugins/capabilityServices";
import {useSourceNavigationHost} from "./useSourceNavigationHost";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
vi.mock("../../core/services/notifications", () => ({notify: {error: vi.fn(), info: vi.fn(), success: vi.fn()}}));

let previous: AppRuntime, owner: AppRuntime, host: HTMLDivElement, root: ReturnType<typeof createRoot>;

beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  const memory = new Map<string, string>();
  owner = {
    mode: "browser",
    storage: {
      get length() { return memory.size; },
      getItem: key => memory.get(key) ?? null,
      setItem: (key, value) => { memory.set(key, value); },
      removeItem: key => { memory.delete(key); },
      key: index => [...memory.keys()][index] ?? null,
      clear: () => memory.clear(),
    },
    gateways: {},
    dispose() {},
  };
  selectAppRuntime(owner);
  selectAppStorage(owner.storage);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  selectAppRuntime(previous);
});

type Outcome = {ok: true; value: unknown} | {ok: false; reason: unknown};

async function navigate(href: string): Promise<Outcome> {
  let outcome!: Promise<Outcome>;
  await act(async () => {
    outcome = navigateSource(href).then(
      value => ({ok: true as const, value}),
      reason => ({ok: false as const, reason}),
    );
  });
  for (let turn = 0; turn < 30; turn += 1) {
    let settled: Outcome | undefined;
    void outcome.then(value => { settled = value; });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    if (settled) return settled;
  }
  throw new Error("来源导航没有结束");
}

const rejected = (outcome: Outcome) => outcome.ok ? "" : outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);

it("lazily activates note.embeds and opens plugin assets via source://assets/<kind>/<id>", async () => {
  const open = vi.fn(async () => undefined);
  const describe = vi.fn(async (_kind: string, targetIds: readonly string[]) => targetIds.map(targetId =>
    targetId === "asset-9932885866b4"
      ? {targetId, state: "available" as const, title: "三维论证框架", detail: "更新于 2026-12-23", display: {form: "card" as const}}
      : {targetId, state: "missing" as const},
  ));
  let activated = false;
  const ensureCapabilityActivated = vi.fn(async (capabilityId: string) => {
    if (capabilityId === "note.embeds" && !activated) {
      activated = true;
      provideCapabilityService({
        id: "note.embeds",
        version: 1,
        pluginId: "vector_canvas",
        packageKey: undefined,
        service: {
          kinds: async () => [{kind: "canvas", title: "矢量画布"}],
          describe,
          open,
        },
        available: () => true,
      });
    }
  });

  function Shell() {
    useSourceNavigationHost({
      composition: {} as WorkbenchComposition,
      chooseView: vi.fn(() => true),
      research: vi.fn(),
      pdf: vi.fn(),
      note: vi.fn(),
      ensureCapabilityActivated,
    });
    return null;
  }

  await act(async () => root.render(<Shell />));

  // Clicking source://assets/<kind>/<id> triggers lazy activation and opens the target asset.
  const ok = await navigate("source://assets/canvas/asset-9932885866b4");
  expect(ok).toEqual({ok: true, value: undefined});
  expect(ensureCapabilityActivated).toHaveBeenCalledWith("note.embeds");
  expect(open).toHaveBeenCalledExactlyOnceWith({kind: "canvas", targetId: "asset-9932885866b4"});

  // Source directory + tooltip hint expose readable title/detail without raw IDs.
  const resolved = await resolveSourcePath(
    sourceDirectory({
      catalog: {get: async () => { throw new Error("unused"); }},
      notes: {
        loadDocument: async () => { throw new Error("unused"); },
        listPages: async () => [],
        listReadingNotes: async () => [],
        getReadingNote: async () => undefined,
      },
      projects: {listProjects: async () => [], listFiles: async () => []},
      assets: getAssetDirectoryGateway(),
    }),
    parseSourceLink("source://assets/canvas/asset-9932885866b4"),
  );
  expect(resolved.value.kind).toBe("asset");
  expect(sourceLinkHint(resolved.value)).toEqual(["矢量画布：三维论证框架", "更新于 2026-12-23"]);

  // Unknown asset IDs fail cleanly as missing file objects.
  expect(rejected(await navigate("source://assets/canvas/missing-id"))).toContain("找不到文件对象");

  // Unsupported locators on assets are rejected explicitly.
  expect(rejected(await navigate("source://assets/canvas/asset-9932885866b4:#line{1-1:1-2}"))).toContain("不支持此定位符");
});
