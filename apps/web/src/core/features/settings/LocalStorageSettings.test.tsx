// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DictionaryDownloadStatus } from "@research-assistant/core/dictionary";
import { LocalStorageSettings } from "./LocalStorageSettings";

const gateway = vi.hoisted(() => ({ getReport: vi.fn(), scan: vi.fn(), clean: vi.fn(), cancel: vi.fn() }));
const models = vi.hoisted(() => ({ getModelStorage: vi.fn(), deleteModels: vi.fn() }));
const dictionaryListeners = vi.hoisted(() => new Set<(status: DictionaryDownloadStatus) => void>());
const dictionary = vi.hoisted(() => ({
  getStatus: vi.fn(),
  startDownload: vi.fn(),
  cancelDownload: vi.fn(),
  deleteDictionary: vi.fn(),
  subscribeStatus: vi.fn((listener: (status: DictionaryDownloadStatus) => void) => {
    dictionaryListeners.add(listener);
    return () => { dictionaryListeners.delete(listener); };
  }),
  promptDownload: vi.fn(),
}));
const platform = vi.hoisted(() => ({ desktop: true }));
vi.mock("../../services/doclingGateway", () => ({ getDoclingGateway: () => models }));
vi.mock("../../services/contentStorageGateway", () => ({ getContentStorageGateway: () => gateway }));
vi.mock("../../services/dictionaryDownloadCoordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/dictionaryDownloadCoordinator")>();
  return {
    ...actual,
    getDictionaryDownloadGateway: () => dictionary,
  };
});
vi.mock("../../runtime/appRuntime", () => ({ hasPlatformCapabilities: () => true }));
vi.mock("../../runtime/platformCore", () => ({ isDesktopRuntime: () => platform.desktop }));

function makeDictionaryStatus(overrides: Partial<DictionaryDownloadStatus> = {}): DictionaryDownloadStatus {
  return {
    state: "not_installed",
    source: null,
    installedVersion: null,
    progressPercent: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    processedShards: 0,
    totalShards: 0,
    installedBytes: 0,
    lastError: null,
    ...overrides,
  };
}

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks();
  dictionaryListeners.clear();
  platform.desktop = true;
  models.getModelStorage.mockResolvedValue({ totalBytes: 0, downloading: false });
  dictionary.getStatus.mockResolvedValue(makeDictionaryStatus());
  dictionary.startDownload.mockResolvedValue(makeDictionaryStatus({ state: "downloading", progressPercent: 10 }));
  dictionary.cancelDownload.mockResolvedValue(true);
  dictionary.deleteDictionary.mockResolvedValue(makeDictionaryStatus());
  gateway.getReport.mockResolvedValue({ totalBytes: 300, totalObjectCount: 10, currentReferencedBytes: 120, historyOnlyBytes: 90, pinnedHistoryBytes: 20, pinnedHistoryObjectCount: 1, graceBytes: 60, reclaimableBytes: 30, reclaimableObjectCount: 2, availableBytes: 1024, backfillStatus: "complete", isLowDiskSpace: false });
  gateway.clean.mockResolvedValue({ deletedBytes: 30, deletedObjectCount: 2, prunedRevisionCount: 0 });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});

it("includes model usage in totals and clears it only after confirmed deletion", async () => {
  models.getModelStorage.mockResolvedValue({ totalBytes: 1024, installedVersion: "FP32-v1", downloading: false });
  const confirm = vi.fn(() => false); window.confirm = confirm;
  models.deleteModels.mockImplementation(async () => { models.getModelStorage.mockResolvedValue({ totalBytes: 0, downloading: false }); return { totalBytes: 0, downloading: false }; });
  await act(async () => root.render(<LocalStorageSettings />));
  expect(host.textContent).toContain("1.3 KiB 已使用");
  expect(host.textContent).toContain("Docling 模型");
  expect(host.textContent).toContain("FP32-v1");
  await act(async () => button("删除模型").click()); expect(models.deleteModels).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await act(async () => button("删除模型").click());
  expect(models.deleteModels).toHaveBeenCalledOnce(); expect(host.textContent).toContain("300 B 已使用");
  expect(button("删除模型").disabled).toBe(true);
});

it("disables deletion during downloads", async () => {
  models.getModelStorage.mockResolvedValue({ totalBytes: 1024, downloading: true });
  await act(async () => root.render(<LocalStorageSettings />));
  expect(button("删除模型").disabled).toBe(true);
});
it("preserves model usage after a busy-service rejection", async () => {
  models.getModelStorage.mockResolvedValue({ totalBytes: 1024, downloading: false });
  window.confirm = vi.fn(() => true);
  models.deleteModels.mockRejectedValue({ code: "models_unavailable", message: "其他客户端正在使用模型" });
  await act(async () => root.render(<LocalStorageSettings />));
  await act(async () => button("删除模型").click());
  expect(host.textContent).toContain("1.3 KiB 已使用");
  expect(button("删除模型").disabled).toBe(false);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function button(label: string): HTMLButtonElement { return [...host.querySelectorAll("button")].find(item => item.textContent === label)!; }
it("shows actual usage with grouped actions and keeps retention details in a hint", async () => {
  await act(async () => root.render(<LocalStorageSettings />));
  expect(host.textContent).toContain("300 B 已使用"); expect(host.textContent).toContain("当前可回收 30 B");
  expect(host.querySelector('[role="img"]')).not.toBeNull();
  expect(host.querySelector(".settings-storage-overview")?.textContent).toContain("磁盘可用空间 1 KiB");
  for (const removed of ["查看存储明细", "对象总占用", "固定历史占用", "历史引用索引"]) expect(host.textContent).not.toContain(removed);
  expect(host.textContent).not.toContain("保留 14 天"); expect(host.querySelector('[aria-label="历史版本保留规则"]')).not.toBeNull();
  await act(async () => button("清理").click()); expect(gateway.clean).toHaveBeenCalledWith(false);
});
it("labels browser availability as site quota rather than free disk space", async () => {
  platform.desktop = false;
  await act(async () => root.render(<LocalStorageSettings />));
  expect(host.querySelector(".settings-storage-overview")?.textContent).toContain("站点可用配额 1 KiB");
  expect(host.textContent).not.toContain("磁盘可用空间");
});
it("retains the extra confirmation before cleaning objects in the grace period", async () => {
  const confirm = vi.fn(() => false); vi.stubGlobal("confirm", confirm); window.confirm = confirm;
  await act(async () => root.render(<LocalStorageSettings />));
  await act(async () => host.querySelector<HTMLInputElement>('[role="switch"]')!.click());
  await act(async () => button("清理").click()); expect(confirm).toHaveBeenCalledOnce(); expect(gateway.clean).not.toHaveBeenCalled();
  confirm.mockReturnValue(true); await act(async () => button("清理").click()); expect(gateway.clean).toHaveBeenCalledWith(true);
});
it("includes Docling page cache in storage totals and refreshes after cleanup", async () => {
  models.getModelStorage.mockResolvedValue({ totalBytes: 0, pageCacheBytes: 2048, downloading: false });
  gateway.clean.mockImplementation(async () => {
    models.getModelStorage.mockResolvedValue({ totalBytes: 0, pageCacheBytes: 0, downloading: false });
    return { deletedBytes: 2078, deletedObjectCount: 5, prunedRevisionCount: 0, cleanupWarnings: [] };
  });
  await act(async () => root.render(<LocalStorageSettings />));
  expect(host.textContent).toContain("Docling 解析缓存");
  expect(host.textContent).toContain("Docling 解析缓存 2 KiB");
  expect(host.textContent).toContain("2.3 KiB 已使用");
  await act(async () => button("清理").click());
  expect(gateway.clean).toHaveBeenCalledWith(false);
  expect(host.textContent).toContain("300 B 已使用");
});

it("displays offline dictionary usage, supports download/cancel, and deletes only after confirmation", async () => {
  const ready = makeDictionaryStatus({
    state: "ready",
    source: "local",
    installedVersion: "ecdict-v2",
    progressPercent: 100,
    installedBytes: 2048,
  });
  dictionary.getStatus.mockResolvedValue(ready);
  const confirm = vi.fn(() => false);
  window.confirm = confirm;
  dictionary.deleteDictionary.mockImplementation(async () => {
    const empty = makeDictionaryStatus();
    dictionary.getStatus.mockResolvedValue(empty);
    return empty;
  });

  await act(async () => root.render(<LocalStorageSettings />));
  expect(host.textContent).toContain("离线词库 (ecdict-v2)");
  expect(host.textContent).toContain("2.3 KiB 已使用");
  expect(button("删除词库")?.getAttribute("data-slot")).toBe("button");

  // Cancelling confirmation preserves dictionary.
  await act(async () => button("删除词库").click());
  expect(confirm).toHaveBeenCalledOnce();
  expect(dictionary.deleteDictionary).not.toHaveBeenCalled();

  // Confirming deletes dictionary and switches button to '下载词库'.
  confirm.mockReturnValue(true);
  await act(async () => button("删除词库").click());
  expect(dictionary.deleteDictionary).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("300 B 已使用");
  expect(button("下载词库")).toBeDefined();

  // Clicking '下载词库' starts download and live status updates show progress + '中止'.
  const downloading = makeDictionaryStatus({
    state: "downloading",
    progressPercent: 50,
    downloadedBytes: 75 * 1024 * 1024,
    totalBytes: 150 * 1024 * 1024,
  });
  dictionary.startDownload.mockImplementation(async () => {
    for (const listener of dictionaryListeners) listener(downloading);
    return downloading;
  });
  await act(async () => button("下载词库").click());
  expect(dictionary.startDownload).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("正在下载离线词库… 50%");
  expect(host.querySelector('[data-slot="progress"]')).not.toBeNull();
  expect(button("中止")).toBeDefined();

  await act(async () => button("中止").click());
  expect(dictionary.cancelDownload).toHaveBeenCalledOnce();
});

it("shows compact upgrade entry when legacy ecdict-v2 is installed and displays real ecdict-v3 disk usage without upgrade button", async () => {
  const legacyV2 = makeDictionaryStatus({
    state: "ready",
    source: "local",
    installedVersion: "ecdict-v2",
    progressPercent: 100,
    installedBytes: 460 * 1024 * 1024,
  });
  dictionary.getStatus.mockResolvedValue(legacyV2);

  await act(async () => root.render(<LocalStorageSettings />));
  expect(host.textContent).toContain("离线词库 (ecdict-v2)");
  expect(host.textContent).toContain("460 MiB");
  expect(host.textContent).toContain("释放约 290 MB 空间");
  const upgradeButton = button("升级为紧凑词库");
  expect(upgradeButton).toBeDefined();
  expect(upgradeButton.getAttribute("data-slot")).toBe("button");

  const upgrading = makeDictionaryStatus({
    state: "downloading",
    installedVersion: "ecdict-v2",
    progressPercent: 30,
    downloadedBytes: 50 * 1024 * 1024,
    totalBytes: 170 * 1024 * 1024,
  });
  dictionary.startDownload.mockImplementation(async () => {
    for (const listener of dictionaryListeners) listener(upgrading);
    return upgrading;
  });
  await act(async () => upgradeButton.click());
  expect(dictionary.startDownload).toHaveBeenCalledOnce();
  expect(button("中止")).toBeDefined();

  // After upgrade completes to ecdict-v3, real compact usage is shown and upgrade button disappears.
  const upgradedV3 = makeDictionaryStatus({
    state: "ready",
    source: "local",
    installedVersion: "ecdict-v3",
    progressPercent: 100,
    installedBytes: 170 * 1024 * 1024,
  });
  await act(async () => {
    for (const listener of dictionaryListeners) listener(upgradedV3);
  });
  expect(host.textContent).toContain("离线词库 (ecdict-v3)");
  expect(host.textContent).toContain("170 MiB");
  expect(button("升级为紧凑词库")).toBeUndefined();
  expect(button("删除词库")).toBeDefined();
});
