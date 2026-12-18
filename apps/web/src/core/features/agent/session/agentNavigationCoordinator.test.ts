// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import {
  CONVERSATION_PENDING_STORAGE_KEY,
  INDEPENDENT_SELECTED_STORAGE_KEY,
  NavigationEpochController,
  PendingCanvasMessageGate,
  contextAutoStorageKey,
  independentSessionStorage,
} from "./agentNavigationCoordinator";

function createMemoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: index => [...values.keys()][index] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: key => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}

describe("NavigationEpochController", () => {
  it("invalidates captured async guards monotonically when epoch advances", () => {
    const epoch = new NavigationEpochController();
    expect(epoch.current).toBe(0);
    const firstGuard = epoch.captureGuard();
    expect(firstGuard()).toBe(true);

    const next = epoch.advance();
    expect(next).toBe(1);
    expect(firstGuard()).toBe(false);
    expect(epoch.isCurrent(1)).toBe(true);
    expect(epoch.isCurrent(0)).toBe(false);
  });
});

describe("PendingCanvasMessageGate", () => {
  it("enforces single-flight external message submission and clears upon resolution", async () => {
    const gate = new PendingCanvasMessageGate();
    const published = vi.fn();

    const firstPromise = gate.enqueue({ text: "hello" }, published);
    expect(gate.hasActive).toBe(true);
    expect(published).toHaveBeenCalledTimes(1);

    await expect(gate.enqueue({ text: "concurrent" }, published)).rejects.toThrow(
      "聊天窗正在处理请求，请稍后重试。",
    );

    gate.current?.resolve();
    await expect(firstPromise).resolves.toBeUndefined();
    expect(gate.hasActive).toBe(false);
    expect(published).toHaveBeenLastCalledWith(null);
  });

  it("rejects the active request cleanly when rejectActive is called", async () => {
    const gate = new PendingCanvasMessageGate();
    const published = vi.fn();
    const pending = gate.enqueue({ text: "will cancel" }, published);

    gate.rejectActive(new Error("聊天窗已关闭。"));
    await expect(pending).rejects.toThrow("聊天窗已关闭。");
    expect(gate.hasActive).toBe(false);
    expect(published).toHaveBeenLastCalledWith(null);
  });
});

describe("independentSessionStorage", () => {
  it("tracks pending draft creation, confirmation, and deleted conversation cleanup", () => {
    const storage = createMemoryStorage();
    expect(independentSessionStorage.readStartupSelection(storage)).toEqual({ kind: "none" });

    const draftId = independentSessionStorage.preparePendingDraft(
      storage,
      undefined,
      () => "draft-conv-1",
    );
    expect(draftId).toBe("draft-conv-1");
    expect(storage.getItem(CONVERSATION_PENDING_STORAGE_KEY)).toBe("draft-conv-1");
    expect(storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY)).toBe("draft-conv-1");
    expect(independentSessionStorage.readStartupSelection(storage)).toEqual({
      kind: "pending",
      conversationId: "draft-conv-1",
    });

    // Reuses existing pending draft instead of minting a duplicate UUID
    expect(
      independentSessionStorage.preparePendingDraft(storage, undefined, () => "draft-conv-2"),
    ).toBe("draft-conv-1");

    // Confirming persistence clears pending marker while keeping selection
    expect(independentSessionStorage.confirmPersisted(storage, "draft-conv-1")).toBe(true);
    expect(storage.getItem(CONVERSATION_PENDING_STORAGE_KEY)).toBeNull();
    expect(independentSessionStorage.readStartupSelection(storage)).toEqual({
      kind: "persisted",
      conversationId: "draft-conv-1",
    });

    // Populate associated independent keys and verify purge cleans all of them
    storage.setItem(`research-assistant:independent-draft:${draftId}`, "draft");
    storage.setItem(`research-assistant:independent-input:${draftId}`, "input");
    storage.setItem(contextAutoStorageKey(draftId), "note:1");
    independentSessionStorage.purgeDeletedConversation(storage, draftId);

    expect(storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(`research-assistant:independent-draft:${draftId}`)).toBeNull();
    expect(storage.getItem(`research-assistant:independent-input:${draftId}`)).toBeNull();
    expect(storage.getItem(contextAutoStorageKey(draftId))).toBeNull();
  });
});
