import { beforeEach, describe, expect, it, vi } from "vitest";

const desktopMocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => undefined),
  listen: vi.fn(),
  getCurrentWindow: vi.fn(),
  hide: vi.fn(async () => undefined),
  show: vi.fn(async () => undefined),
  isVisible: vi.fn(async () => false),
  close: vi.fn(async () => undefined),
  onCloseRequested: vi.fn(),
  quitHandler: undefined as (() => Promise<void>) | undefined,
  closeHandler: undefined as ((event: { preventDefault(): void }) => Promise<void>) | undefined,
  keydownHandler: undefined as ((event: KeyboardEvent) => void) | undefined,
}));

vi.mock("../core/runtime/platformCore", () => ({
  invoke: desktopMocks.invoke,
  isDesktopRuntime: () => true,
}));
vi.mock("../core/runtime/platformEvents", () => ({listen: desktopMocks.listen}));
vi.mock("../core/runtime/platformWindow", () => ({
  getCurrentWindow: desktopMocks.getCurrentWindow,
}));

import { getReaderCloseCoordinator } from "../core/workspace/DocumentCloseCoordinator";
import { desktopCloseIntent, installDesktopLifecycle } from "./desktopLifecycle";
import {selectAppStorage} from "../core/runtime/appStorage";
import {registerStoragePersistence} from "../core/runtime/storagePersistence";

beforeEach(() => {
  selectAppStorage({length:0,key:()=>null,getItem:()=>null,setItem:()=>{},removeItem:()=>{},clear:()=>{}});
  vi.clearAllMocks();
  desktopMocks.quitHandler = undefined;
  desktopMocks.closeHandler = undefined;
  desktopMocks.keydownHandler = undefined;
  desktopMocks.listen.mockImplementation(async (_event: string, handler: () => Promise<void>) => {
    desktopMocks.quitHandler = handler;
    return vi.fn();
  });
  desktopMocks.onCloseRequested.mockImplementation(async (
    handler: (event: { preventDefault(): void }) => Promise<void>,
  ) => {
    desktopMocks.closeHandler = handler;
    return vi.fn();
  });
  desktopMocks.getCurrentWindow.mockReturnValue({
    hide: desktopMocks.hide,
    show: desktopMocks.show,
    isVisible: desktopMocks.isVisible,
    close: desktopMocks.close,
    onCloseRequested: desktopMocks.onCloseRequested,
  });
  vi.stubGlobal("window", {
    addEventListener: vi.fn((event: string, handler: (event: KeyboardEvent) => void) => {
      if (event === "keydown") desktopMocks.keydownHandler = handler;
    }),
    removeEventListener: vi.fn(),
  });
});

describe("desktop reader lifecycle policy", () => {
  it("waits for workspace preference persistence and refuses quit on storage failure",async()=>{
    const flush=vi.fn().mockRejectedValueOnce(new Error("WORKSPACE_STORAGE_FAILED")).mockResolvedValue(undefined);
    const storage:Storage={length:0,key:()=>null,getItem:()=>null,setItem:()=>{},removeItem:()=>{},clear:()=>{}};
    registerStoragePersistence(storage,{backend:"IndexedDB",pending:true,error:undefined,resetting:false,flush,retry:async()=>{},reset:async()=>{},subscribe:()=>()=>{},close:()=>{}});
    selectAppStorage(storage);
    const onError=vi.fn(),stop=await installDesktopLifecycle({onError});
    try {
      await desktopMocks.quitHandler?.();
      expect(desktopMocks.invoke).not.toHaveBeenCalled();expect(onError).toHaveBeenCalledWith(expect.stringContaining("WORKSPACE_STORAGE_FAILED"));
      await desktopMocks.quitHandler?.();expect(flush).toHaveBeenCalledTimes(2);expect(desktopMocks.invoke).toHaveBeenCalledWith("confirm_app_quit");
    } finally {stop();}
  });
  it("maps Cmd+W to the active PDF tab before the native window", async () => {
    expect(desktopCloseIntent(true)).toBe("reader-tab");
    expect(desktopCloseIntent(false)).toBe("window");
    const commit = vi.fn();
    const unregister = getReaderCloseCoordinator().register("desktop-active", {
      isActive: () => true,
      prepare: vi.fn().mockResolvedValue(true),
      commit,
    });
    const uninstall = await installDesktopLifecycle();
    try {
      let prevented = false;
      desktopMocks.keydownHandler?.({
        key: "w",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        defaultPrevented: false,
        preventDefault: () => { prevented = true; },
      } as KeyboardEvent);
      await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce());
      expect(prevented).toBe(true);
      expect(desktopMocks.close).not.toHaveBeenCalled();
    } finally {
      uninstall();
      unregister();
    }
  });

  it("prepares and hides the window for Cmd+W when no reader tab is active", async () => {
    const uninstall = await installDesktopLifecycle();
    try {
      desktopMocks.keydownHandler?.({
        key: "w",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        defaultPrevented: false,
        preventDefault: vi.fn(),
      } as unknown as KeyboardEvent);
      await vi.waitFor(() => expect(desktopMocks.hide).toHaveBeenCalledOnce());
      expect(desktopMocks.isVisible).toHaveBeenCalledOnce();
      expect(desktopMocks.close).not.toHaveBeenCalled();
      expect(desktopMocks.invoke).not.toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });

  it("prepares sessions before hiding a requested window", async () => {
    const prepare = vi.fn().mockResolvedValue(true);
    const unregister = getReaderCloseCoordinator().register("desktop-window", {
      isActive: () => false,
      prepare,
      commit: vi.fn(),
    });
    const uninstall = await installDesktopLifecycle();
    try {
      const preventDefault = vi.fn();
      await desktopMocks.closeHandler?.({ preventDefault });
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(prepare).toHaveBeenCalledOnce();
      expect(desktopMocks.hide).toHaveBeenCalledOnce();
      expect(desktopMocks.isVisible).toHaveBeenCalledOnce();
      expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(desktopMocks.hide.mock.invocationCallOrder[0] ?? 0);
      expect(desktopMocks.hide.mock.invocationCallOrder[0]).toBeLessThan(desktopMocks.isVisible.mock.invocationCallOrder[0] ?? 0);
    } finally {
      uninstall();
      unregister();
    }
  });

  it("prepares sessions before confirming a native app quit", async () => {
    const prepare = vi.fn().mockResolvedValue(true);
    const unregister = getReaderCloseCoordinator().register("desktop-quit", {
      isActive: () => false,
      prepare,
      commit: vi.fn(),
    });
    const uninstall = await installDesktopLifecycle();
    try {
      await desktopMocks.quitHandler?.();
      expect(prepare).toHaveBeenCalledOnce();
      expect(desktopMocks.invoke).toHaveBeenCalledWith("confirm_app_quit");
      expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(desktopMocks.invoke.mock.invocationCallOrder[0] ?? 0);
    } finally {
      uninstall();
      unregister();
    }
  });

  it("keeps the window open when durable recovery preparation fails", async () => {
    const unregister = getReaderCloseCoordinator().register("desktop-recovery-failure", {
      isActive: () => false,
      prepare: vi.fn().mockResolvedValue(false),
      commit: vi.fn(),
    });
    const uninstall = await installDesktopLifecycle();
    try {
      await desktopMocks.closeHandler?.({ preventDefault: vi.fn() });
      await desktopMocks.quitHandler?.();
      expect(desktopMocks.hide).not.toHaveBeenCalled();
      expect(desktopMocks.invoke).not.toHaveBeenCalled();
    } finally {
      uninstall();
      unregister();
    }
  });

  it("reports native Agent shutdown failure and permits another quit attempt", async () => {
    const onError = vi.fn();
    desktopMocks.invoke.mockRejectedValueOnce(new Error("Agent 会话尚未完成保存，请稍后重试退出。"));
    const uninstall = await installDesktopLifecycle({ onError });
    try {
      await desktopMocks.quitHandler?.();
      expect(onError).toHaveBeenCalledWith("退出应用失败：Agent 会话尚未完成保存，请稍后重试退出。");
      expect(desktopMocks.hide).not.toHaveBeenCalled();
      await desktopMocks.quitHandler?.();
      expect(desktopMocks.invoke).toHaveBeenCalledTimes(2);
    } finally {
      uninstall();
    }
  });

  it("reports a failed hide and releases the lock so closing can be retried", async () => {
    const onError = vi.fn();
    desktopMocks.hide.mockRejectedValueOnce(new Error("window.hide not allowed"));
    const uninstall = await installDesktopLifecycle({ onError });
    try {
      await desktopMocks.closeHandler?.({ preventDefault: vi.fn() });
      expect(onError).toHaveBeenCalledWith("关闭窗口失败：window.hide not allowed");

      await desktopMocks.closeHandler?.({ preventDefault: vi.fn() });
      expect(desktopMocks.hide).toHaveBeenCalledTimes(2);
      expect(desktopMocks.isVisible).toHaveBeenCalledOnce();
    } finally {
      uninstall();
    }
  });

  it("reports when the native window remains visible after hide", async () => {
    const onError = vi.fn();
    desktopMocks.isVisible.mockResolvedValueOnce(true);
    const uninstall = await installDesktopLifecycle({ onError });
    try {
      await desktopMocks.closeHandler?.({ preventDefault: vi.fn() });
      expect(onError).toHaveBeenCalledWith("关闭窗口失败：窗口仍然可见，请重试");
    } finally {
      uninstall();
    }
  });

  it("reveals a hidden window and notifies when quit preparation returns false, and allows retry", async () => {
    const onError = vi.fn();
    const prepare = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const unregister = getReaderCloseCoordinator().register("desktop-hidden-quit-block", {
      isActive: () => false,
      prepare,
      commit: vi.fn(),
    });
    desktopMocks.isVisible.mockResolvedValueOnce(false);
    const uninstall = await installDesktopLifecycle({ onError });
    try {
      await desktopMocks.quitHandler?.();
      expect(desktopMocks.show).toHaveBeenCalledOnce();
      expect(onError).toHaveBeenCalledWith("存在未完成的保存或文档冲突，请处理后再退出。");
      expect(desktopMocks.invoke).not.toHaveBeenCalled();

      // Lock is released so a subsequent quit succeeds once resolved.
      await desktopMocks.quitHandler?.();
      expect(desktopMocks.invoke).toHaveBeenCalledWith("confirm_app_quit");
    } finally {
      uninstall();
      unregister();
    }
  });

  it("reveals a hidden window when confirm_app_quit fails", async () => {
    const onError = vi.fn();
    desktopMocks.isVisible.mockResolvedValueOnce(false);
    desktopMocks.invoke.mockRejectedValueOnce(new Error("DATABASE_BUSY"));
    const uninstall = await installDesktopLifecycle({ onError });
    try {
      await desktopMocks.quitHandler?.();
      expect(desktopMocks.show).toHaveBeenCalledOnce();
      expect(onError).toHaveBeenCalledWith("退出应用失败：DATABASE_BUSY");
    } finally {
      uninstall();
    }
  });
});
