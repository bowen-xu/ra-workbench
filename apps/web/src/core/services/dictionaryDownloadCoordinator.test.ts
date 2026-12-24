/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DictionaryDownloadGateway, DictionaryDownloadStatus } from "@research-assistant/core/dictionary";

const platformCoreMock = vi.hoisted(() => ({
  invoke: vi.fn(),
  isDesktopRuntime: vi.fn(() => true),
}));

const platformEventsMock = vi.hoisted(() => ({
  listen: vi.fn(),
}));

vi.mock("../runtime/platformCore", () => platformCoreMock);
vi.mock("../runtime/platformEvents", () => platformEventsMock);

import { selectAppRuntime } from "../runtime/appRuntime";
import { notify, type NotificationAction } from "./notifications";
import {
  createDictionaryDownloadCoordinator,
  DICTIONARY_DOWNLOAD_TOAST_ID,
  DICTIONARY_PROMPT_TOAST_ID,
  DICTIONARY_STATUS_CHANGED_EVENT,
  getDictionaryDownloadGateway,
  resetDictionaryDownloadCoordinatorForTests,
} from "./dictionaryDownloadCoordinator";

function makeStatus(overrides: Partial<DictionaryDownloadStatus> = {}): DictionaryDownloadStatus {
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

describe("dictionaryDownloadCoordinator", () => {
  let eventHandlers: Map<string, (event: { event: string; id: number; payload: unknown }) => void>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    resetDictionaryDownloadCoordinatorForTests();
    platformCoreMock.isDesktopRuntime.mockReturnValue(true);
    eventHandlers = new Map();
    platformEventsMock.listen.mockImplementation(async (name: string, handler: (event: { event: string; id: number; payload: unknown }) => void) => {
      eventHandlers.set(name, handler);
      return () => {
        eventHandlers.delete(name);
      };
    });
  });

  afterEach(() => {
    resetDictionaryDownloadCoordinatorForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function emitStatusEvent(status: DictionaryDownloadStatus): void {
    const handler = eventHandlers.get(DICTIONARY_STATUS_CHANGED_EVENT);
    expect(handler).toBeDefined();
    handler?.({ event: DICTIONARY_STATUS_CHANGED_EVENT, id: 1, payload: status });
  }

  it("deduplicates auto-prompts after dismissing the toast except for explicit settings reason, without adding a duplicate close action", async () => {
    const infoSpy = vi.spyOn(notify, "info").mockImplementation(() => DICTIONARY_PROMPT_TOAST_ID);
    platformCoreMock.invoke.mockResolvedValue(makeStatus({ state: "not_installed" }));

    const coordinator = createDictionaryDownloadCoordinator();
    await coordinator.promptDownload("lookup");

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const [title, options] = infoSpy.mock.calls[0]!;
    expect(title).toBe("需要下载离线英文词库");
    expect(options?.id).toBe(DICTIONARY_PROMPT_TOAST_ID);
    expect(options?.duration).toBe(10_000);
    expect(String(options?.description)).toContain("本地资源服务");
    expect(String(options?.description)).toContain("151 MB");
    expect(String(options?.description).toLowerCase()).not.toContain("github");

    const actions = options?.actions as readonly NotificationAction[] | undefined;
    expect(actions?.map(a => a.id)).toEqual(["download"]);
    expect(actions?.[0]?.label).toBe("立即下载");
    expect(typeof options?.onDismiss).toBe("function");

    // Dismissing via the toaster's built-in close button suppresses repeat prompts in this session.
    options?.onDismiss?.({ id: DICTIONARY_PROMPT_TOAST_ID } as Parameters<NonNullable<typeof options.onDismiss>>[0]);

    // Subsequent lookup / spellcheck prompts in the same session do not re-spam.
    await coordinator.promptDownload("lookup");
    await coordinator.promptDownload("spellcheck");
    expect(infoSpy).toHaveBeenCalledTimes(1);

    // Explicit settings prompt still surfaces.
    await coordinator.promptDownload("settings");
    expect(infoSpy).toHaveBeenCalledTimes(2);
    coordinator.dispose();
  });

  it("notifies subscribers without showing a toast when promptDownload finds dictionary already ready", async () => {
    const infoSpy = vi.spyOn(notify, "info").mockImplementation(() => DICTIONARY_PROMPT_TOAST_ID);
    const successSpy = vi.spyOn(notify, "success").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);
    const readyStatus = makeStatus({
      state: "ready",
      source: "local",
      installedVersion: "ecdict-v2",
      progressPercent: 100,
      installedBytes: 158_000_000,
    });
    platformCoreMock.invoke.mockResolvedValue(readyStatus);

    const coordinator = createDictionaryDownloadCoordinator();
    const listener = vi.fn();
    coordinator.subscribeStatus(listener);

    await coordinator.promptDownload("lookup");
    expect(infoSpy).not.toHaveBeenCalled();
    expect(successSpy).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledWith(readyStatus);
    coordinator.dispose();
  });

  it("reveals hidden progress toast when promptDownload is called during an active download", async () => {
    const infoSpy = vi.spyOn(notify, "info").mockImplementation(() => DICTIONARY_PROMPT_TOAST_ID);
    const loadingSpy = vi.spyOn(notify, "loading").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);
    const showHiddenSpy = vi.spyOn(notify, "showHidden").mockImplementation(() => undefined);
    platformCoreMock.invoke.mockResolvedValue(
      makeStatus({
        state: "downloading",
        progressPercent: 42,
        downloadedBytes: 64 * 1024 * 1024,
        totalBytes: 151 * 1024 * 1024,
      }),
    );

    const coordinator = createDictionaryDownloadCoordinator();
    await coordinator.promptDownload("spellcheck");

    expect(infoSpy).not.toHaveBeenCalled();
    expect(loadingSpy).toHaveBeenCalledWith(
      "正在下载离线词库… 42%",
      expect.objectContaining({ id: DICTIONARY_DOWNLOAD_TOAST_ID, description: "64.0 MB / 151.0 MB" }),
    );
    expect(showHiddenSpy).toHaveBeenCalledTimes(1);
    coordinator.dispose();
  });

  it("tracks live stage transitions, polls only while active, supports cancellation, and notifies completion", async () => {
    const loadingSpy = vi.spyOn(notify, "loading").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);
    const successSpy = vi.spyOn(notify, "success").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);
    const infoSpy = vi.spyOn(notify, "info").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);

    let currentBackendStatus = makeStatus({
      state: "downloading",
      progressPercent: 25,
      downloadedBytes: 38 * 1024 * 1024,
      totalBytes: 152 * 1024 * 1024,
    });

    platformCoreMock.invoke.mockImplementation(async (command: string) => {
      if (command === "download_dictionary") return currentBackendStatus;
      if (command === "get_dictionary_status") return currentBackendStatus;
      if (command === "cancel_dictionary_download") {
        currentBackendStatus = makeStatus({ state: "cancelled" });
        return true;
      }
      throw new Error(`unexpected command ${command}`);
    });

    const coordinator = createDictionaryDownloadCoordinator({ pollIntervalMs: 500 });
    const received: DictionaryDownloadStatus[] = [];
    coordinator.subscribeStatus(status => received.push(status));

    await coordinator.startDownload();
    expect(loadingSpy).toHaveBeenLastCalledWith(
      "正在下载离线词库… 25%",
      expect.objectContaining({
        id: DICTIONARY_DOWNLOAD_TOAST_ID,
        description: "38.0 MB / 152.0 MB",
      }),
    );

    // Polling runs every 500ms while active.
    const statusCallsBeforePoll = platformCoreMock.invoke.mock.calls.filter(([c]) => c === "get_dictionary_status").length;
    await vi.advanceTimersByTimeAsync(500);
    const statusCallsAfterPoll = platformCoreMock.invoke.mock.calls.filter(([c]) => c === "get_dictionary_status").length;
    expect(statusCallsAfterPoll).toBeGreaterThan(statusCallsBeforePoll);

    // Stage transitions via Core events update toast text cleanly.
    emitStatusEvent(makeStatus({ state: "verifying", progressPercent: 60 }));
    expect(loadingSpy).toHaveBeenLastCalledWith(
      "正在校验离线词库…",
      expect.objectContaining({ id: DICTIONARY_DOWNLOAD_TOAST_ID, description: "核对文件完整性" }),
    );

    emitStatusEvent(makeStatus({ state: "extracting", progressPercent: 75 }));
    expect(loadingSpy).toHaveBeenLastCalledWith(
      "正在解压离线词库…",
      expect.objectContaining({ id: DICTIONARY_DOWNLOAD_TOAST_ID, description: "解包词库数据" }),
    );

    emitStatusEvent(makeStatus({ state: "building", progressPercent: 90, processedShards: 230, totalShards: 256 }));
    expect(loadingSpy).toHaveBeenLastCalledWith(
      "正在构建本地词库索引… 90%",
      expect.objectContaining({ id: DICTIONARY_DOWNLOAD_TOAST_ID, description: "分片 230/256" }),
    );

    // Cancel action button invokes cancel_dictionary_download and shows cancelled toast.
    const lastOptions = loadingSpy.mock.calls.at(-1)?.[1];
    const cancelAction = (lastOptions?.actions as readonly NotificationAction[] | undefined)?.find(a => a.id === "cancel");
    expect(cancelAction?.label).toBe("中止");
    await cancelAction?.onClick();
    expect(platformCoreMock.invoke).toHaveBeenCalledWith("cancel_dictionary_download", {});
    expect(infoSpy).toHaveBeenCalledWith("已中止离线词库下载", expect.objectContaining({ id: DICTIONARY_DOWNLOAD_TOAST_ID }));

    // Polling stops immediately after terminal state.
    const statusCallsAtCancel = platformCoreMock.invoke.mock.calls.filter(([c]) => c === "get_dictionary_status").length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(platformCoreMock.invoke.mock.calls.filter(([c]) => c === "get_dictionary_status").length).toBe(statusCallsAtCancel);

    // Starting again and reaching ready shows success toast and notifies subscribers.
    currentBackendStatus = makeStatus({ state: "downloading", progressPercent: 10 });
    await coordinator.startDownload();
    emitStatusEvent(makeStatus({ state: "ready", source: "local", installedVersion: "ecdict-v2", progressPercent: 100, installedBytes: 482_400_000 }));
    expect(successSpy).toHaveBeenCalledWith(
      "离线英文词库已就绪",
      expect.objectContaining({
        id: DICTIONARY_DOWNLOAD_TOAST_ID,
        description: "文献离线查词与拼写检查已自动恢复。",
      }),
    );
    expect(received.at(-1)?.state).toBe("ready");
    coordinator.dispose();
  });

  it("shows error toast with retry action on download failure and broadcasts deleteDictionary", async () => {
    const errorSpy = vi.spyOn(notify, "error").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);
    vi.spyOn(notify, "loading").mockImplementation(() => DICTIONARY_DOWNLOAD_TOAST_ID);
    const failedStatus = makeStatus({
      state: "failed",
      lastError: "无法连接本地资源服务（http://127.0.0.1:4174）",
    });
    const readyStatus = makeStatus({
      state: "ready",
      source: "local",
      installedVersion: "ecdict-v2",
      progressPercent: 100,
      installedBytes: 123_456,
    });
    const deletedStatus = makeStatus({ state: "not_installed" });

    let attempt = 0;
    platformCoreMock.invoke.mockImplementation(async (command: string) => {
      if (command === "download_dictionary") {
        attempt += 1;
        return attempt === 1 ? failedStatus : readyStatus;
      }
      if (command === "delete_dictionary_assets") return deletedStatus;
      return failedStatus;
    });

    const coordinator = createDictionaryDownloadCoordinator();
    const listener = vi.fn();
    coordinator.subscribeStatus(listener);

    const first = await coordinator.startDownload();
    expect(first.state).toBe("failed");
    expect(errorSpy).toHaveBeenCalledWith(
      "离线词库下载失败",
      expect.objectContaining({
        id: DICTIONARY_DOWNLOAD_TOAST_ID,
        description: "无法连接本地资源服务（http://127.0.0.1:4174）",
      }),
    );

    // Retry action triggers startDownload again.
    const retryAction = (errorSpy.mock.calls[0]?.[1]?.actions as readonly NotificationAction[] | undefined)?.find(a => a.id === "retry");
    expect(retryAction?.label).toBe("重试");
    await retryAction?.onClick();
    expect(attempt).toBe(2);
    expect(listener).toHaveBeenLastCalledWith(readyStatus);

    // Delete invokes delete_dictionary_assets and broadcasts not_installed.
    const afterDelete = await coordinator.deleteDictionary();
    expect(platformCoreMock.invoke).toHaveBeenCalledWith("delete_dictionary_assets", {});
    expect(afterDelete.state).toBe("not_installed");
    expect(listener).toHaveBeenLastCalledWith(deletedStatus);
    coordinator.dispose();
  });

  it("checks manifest.json in browser preview and honors AppRuntime gateway override", async () => {
    platformCoreMock.isDesktopRuntime.mockReturnValue(false);
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(new Response("not found", { status: 404 }));

    const coordinator = createDictionaryDownloadCoordinator({ fetchAsset: fetchMock });
    expect((await coordinator.getStatus()).state).toBe("ready");
    expect((await coordinator.getStatus()).state).toBe("not_installed");
    coordinator.dispose();

    const override: DictionaryDownloadGateway = {
      getStatus: vi.fn(async () => makeStatus({ state: "ready", source: "local", installedVersion: "ecdict-v2", progressPercent: 100 })),
      startDownload: vi.fn(async () => makeStatus({ state: "ready" })),
      cancelDownload: vi.fn(async () => true),
      deleteDictionary: vi.fn(async () => makeStatus({ state: "not_installed" })),
      subscribeStatus: vi.fn(() => () => undefined),
      promptDownload: vi.fn(async () => undefined),
    };
    const storage = {} as Storage;
    selectAppRuntime({ mode: "browser", storage, gateways: { getDictionaryDownloadGateway: override }, dispose() {} });
    try {
      expect(getDictionaryDownloadGateway()).toBe(override);
    } finally {
      selectAppRuntime({ mode: "browser", storage, gateways: {}, dispose() {} });
    }
  });
});
