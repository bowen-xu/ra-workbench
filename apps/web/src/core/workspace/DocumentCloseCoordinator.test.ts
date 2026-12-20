import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";

const notifyError = vi.hoisted(() => vi.fn());
vi.mock("../services/notifications", () => ({notify: {error: notifyError, info: vi.fn(), success: vi.fn()}}));

import {LEAVE_VIEW_BUDGET_MS, ReaderCloseCoordinator, normalizeCloseOutcome, type ReaderCloseBoundary} from "./DocumentCloseCoordinator";

const never = () => new Promise<never>(() => undefined);
function boundary(overrides: Partial<ReaderCloseBoundary> = {}): ReaderCloseBoundary {
  return {isActive: () => false, prepare: async () => true, commit: vi.fn(), ...overrides};
}

beforeEach(() => notifyError.mockReset());
afterEach(() => vi.useRealTimers());

describe("normalizeCloseOutcome", () => {
  it("normalizes boolean and structured outcomes", () => {
    expect(normalizeCloseOutcome(true)).toEqual({ok: true});
    expect(normalizeCloseOutcome({ok: true})).toEqual({ok: true});
    expect(normalizeCloseOutcome(false)).toEqual({ok: false, message: undefined});
    expect(normalizeCloseOutcome({ok: false, message: "冲突"})).toEqual({ok: false, message: "冲突"});
  });
});

describe("leaveView", () => {
  it("runs only view/tab boundaries of the left view, never other views or floating windows", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const left = vi.fn(() => true), tab = vi.fn(async () => true);
    const otherView = vi.fn(never), floating = vi.fn(never), fallback = vi.fn(never), inactiveLegacy = vi.fn(never);
    coordinator.register("view-a", boundary({surface: {kind: "view", viewId: "view-a"}, onLeaveView: left, prepare: never}));
    coordinator.register("reader:a", boundary({surface: {kind: "tab", viewId: "view-a", tabId: "a"}, prepare: tab}));
    coordinator.register("view-b", boundary({surface: {kind: "view", viewId: "view-b"}, onLeaveView: otherView, prepare: otherView}));
    coordinator.register("note-window", boundary({surface: {kind: "floating"}, onLeaveView: floating, prepare: floating}));
    coordinator.register("workspace:active-tab", boundary({surface: {kind: "shortcut-fallback"}, isActive: () => true, prepare: fallback}));
    coordinator.register("legacy-hidden", boundary({prepare: inactiveLegacy}));
    await expect(coordinator.leaveView("view-a")).resolves.toBe(true);
    expect(left).toHaveBeenCalledOnce();
    expect(tab).toHaveBeenCalledOnce();
    for (const untouched of [otherView, floating, fallback, inactiveLegacy]) expect(untouched).not.toHaveBeenCalled();
  });

  it("prefers onLeaveView and passes an abort signal", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const prepare = vi.fn(async () => true);
    const onLeaveView = vi.fn((options: {readonly signal: AbortSignal}) => { expect(options.signal).toBeInstanceOf(AbortSignal); return {ok: true} as const; });
    coordinator.register("notes", boundary({surface: {kind: "view", viewId: "notes"}, onLeaveView, prepare}));
    await expect(coordinator.leaveView("notes")).resolves.toBe(true);
    expect(onLeaveView).toHaveBeenCalledOnce();
    expect(prepare).not.toHaveBeenCalled();
  });

  it("lets the switch proceed after the budget when a legacy prepare never resolves", async () => {
    vi.useFakeTimers();
    const coordinator = new ReaderCloseCoordinator();
    let received: AbortSignal | undefined;
    coordinator.register("notes", boundary({surface: {kind: "view", viewId: "notes"}, prepare: options => { received = options?.signal; return never(); }}));
    const result = coordinator.leaveView("notes", {budgetMs: 100});
    await vi.advanceTimersByTimeAsync(99);
    let settled = false; void result.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(true);
    expect(received?.aborted).toBe(true);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("uses the default budget when none is given", async () => {
    vi.useFakeTimers();
    const coordinator = new ReaderCloseCoordinator();
    coordinator.register("notes", boundary({surface: {kind: "view", viewId: "notes"}, prepare: never}));
    const result = coordinator.leaveView("notes");
    await vi.advanceTimersByTimeAsync(LEAVE_VIEW_BUDGET_MS);
    await expect(result).resolves.toBe(true);
  });

  it("resolves immediately when the navigation is aborted", async () => {
    const coordinator = new ReaderCloseCoordinator();
    coordinator.register("notes", boundary({surface: {kind: "view", viewId: "notes"}, prepare: never}));
    const controller = new AbortController();
    const result = coordinator.leaveView("notes", {signal: controller.signal, budgetMs: 60_000});
    controller.abort();
    await expect(result).resolves.toBe(true);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("vetoes and reports an explicit failure within the budget", async () => {
    const coordinator = new ReaderCloseCoordinator();
    coordinator.register("text:a", boundary({surface: {kind: "tab", viewId: "notes", tabId: "text:a"}, onLeaveView: () => ({ok: false, message: "localStorage 已满"})}));
    coordinator.register("silent", boundary({surface: {kind: "view", viewId: "notes"}, onLeaveView: () => false}));
    await expect(coordinator.leaveView("notes")).resolves.toBe(false);
    expect(notifyError).toHaveBeenCalledTimes(2);
    expect(notifyError.mock.calls[0]![0]).toContain("text:a");
    expect(notifyError.mock.calls[0]![0]).toContain("localStorage 已满");
    expect(notifyError.mock.calls[1]![0]).toContain("silent");
  });

  it("treats a rejected leave as an explicit failure with its message", async () => {
    const coordinator = new ReaderCloseCoordinator();
    coordinator.register("reader:a", boundary({surface: {kind: "tab", viewId: "library"}, onLeaveView: () => { throw new Error("QuotaExceededError"); }}));
    await expect(coordinator.leaveView("library")).resolves.toBe(false);
    expect(notifyError).toHaveBeenCalledWith(expect.stringContaining("QuotaExceededError"));
  });

  it("ignores failures that arrive after the budget", async () => {
    vi.useFakeTimers();
    const coordinator = new ReaderCloseCoordinator();
    coordinator.register("late", boundary({surface: {kind: "view", viewId: "notes"},
      prepare: () => new Promise(resolve => setTimeout(() => resolve(false), 500))}));
    const result = coordinator.leaveView("notes", {budgetMs: 100});
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(notifyError).not.toHaveBeenCalled();
  });

  it("runs boundaries concurrently", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    for (const id of ["a", "b", "c"]) coordinator.register(id, boundary({surface: {kind: "tab", viewId: "library", tabId: id},
      onLeaveView: async () => { started.push(id); await gate; return true; }}));
    const result = coordinator.leaveView("library", {budgetMs: 60_000});
    await Promise.resolve();
    expect(started).toEqual(["a", "b", "c"]);
    release();
    await expect(result).resolves.toBe(true);
  });

  it("includes a legacy boundary only while it is active", async () => {
    const coordinator = new ReaderCloseCoordinator();
    let active = false;
    const prepare = vi.fn(async () => true);
    coordinator.register("reader:legacy", boundary({isActive: () => active, prepare}));
    await coordinator.leaveView("library");
    expect(prepare).not.toHaveBeenCalled();
    active = true;
    await coordinator.leaveView("library");
    expect(prepare).toHaveBeenCalledOnce();
  });
});

describe("prepareScope", () => {
  function scoped() {
    const coordinator = new ReaderCloseCoordinator();
    const calls: string[] = [];
    const register = (id: string, surface?: ReaderCloseBoundary["surface"]) => coordinator.register(id, boundary({
      ...(surface ? {surface} : {}), prepare: async () => { calls.push(id); return true; }}));
    register("editor-view", {kind: "view", viewId: "editor-view", pluginId: "alpha_plugin"});
    register("reader:a", {kind: "tab", viewId: "view-a", tabId: "a", pluginId: "beta_plugin"});
    register("notes", {kind: "view", viewId: "notes"});
    register("note-window", {kind: "floating"});
    register("editor-window", {kind: "floating", pluginId: "alpha_plugin"});
    register("workspace:active-tab", {kind: "shortcut-fallback"});
    register("legacy");
    return {coordinator, calls};
  }

  it("plugin scope prepares only that plugin's boundaries plus legacy and host floating ones", async () => {
    const {coordinator, calls} = scoped();
    await expect(coordinator.prepareScope({kind: "plugin", pluginId: "beta_plugin"})).resolves.toBe(true);
    expect(calls.sort()).toEqual(["legacy", "note-window", "reader:a"]);
  });

  it("view scope prepares that view's boundaries plus legacy ones", async () => {
    const {coordinator, calls} = scoped();
    await coordinator.prepareScope({kind: "view", viewId: "editor-view"});
    expect(calls.sort()).toEqual(["editor-view", "legacy"]);
  });

  it("tab scope matches the registration id or the tab id", async () => {
    const {coordinator, calls} = scoped();
    await coordinator.prepareScope({kind: "tab", id: "a"});
    await coordinator.prepareScope({kind: "tab", id: "notes"});
    expect(calls).toEqual(["reader:a", "notes"]);
  });

  it("all scope, and the prepareAll alias, include every boundary", async () => {
    const {coordinator, calls} = scoped();
    await coordinator.prepareScope({kind: "all"});
    expect(calls).toHaveLength(7);
    calls.length = 0;
    await coordinator.prepareAll();
    expect(calls).toHaveLength(7);
  });

  it("reports every failure and passes the signal", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const controller = new AbortController();
    const prepare = vi.fn(async () => ({ok: false, message: "正在保存"}) as const);
    coordinator.register("text:a", boundary({surface: {kind: "tab", viewId: "notes"}, prepare}));
    coordinator.register("canvas", boundary({surface: {kind: "view", viewId: "canvas", pluginId: "canvas_plugin"}, prepare: async () => false}));
    await expect(coordinator.prepareScope({kind: "all"}, {signal: controller.signal})).resolves.toBe(false);
    expect(prepare).toHaveBeenCalledWith({signal: controller.signal});
    expect(notifyError).toHaveBeenCalledTimes(2);
    expect(notifyError.mock.calls.map(call => String(call[0])).join("\n")).toMatch(/text:a.*正在保存/u);
  });

  it("cancels silently when aborted", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const controller = new AbortController();
    coordinator.register("slow", boundary({prepare: async () => { controller.abort(); return false; }}));
    await expect(coordinator.prepareScope({kind: "all"}, {signal: controller.signal})).resolves.toBe(false);
    expect(notifyError).not.toHaveBeenCalled();
  });
});

describe("closeActive", () => {
  it("prefers floating > tab > legacy > view > shortcut fallback regardless of registration order", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const commits: string[] = [];
    const active = new Set<string>();
    const register = (id: string, surface?: ReaderCloseBoundary["surface"]) => coordinator.register(id, boundary({
      ...(surface ? {surface} : {}), isActive: () => active.has(id), commit: () => { commits.push(id); }}));
    register("workspace:active-tab", {kind: "shortcut-fallback"});
    register("view", {kind: "view", viewId: "editor-view"});
    register("legacy");
    register("tab", {kind: "tab", viewId: "view-a"});
    register("floating", {kind: "floating"});
    for (const id of ["workspace:active-tab", "view", "legacy", "tab", "floating"]) active.add(id);
    for (const expected of ["floating", "tab", "legacy", "view", "workspace:active-tab"]) {
      await coordinator.closeActive();
      active.delete(expected);
    }
    expect(commits).toEqual(["floating", "tab", "legacy", "view", "workspace:active-tab"]);
  });

  it("returns false without an active boundary", async () => {
    const coordinator = new ReaderCloseCoordinator();
    coordinator.register("tab", boundary({surface: {kind: "tab", viewId: "library"}}));
    await expect(coordinator.closeActive()).resolves.toBe(false);
  });
});

describe("close", () => {
  it("keeps a bare veto silent but reports a veto with a message", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const commit = vi.fn();
    coordinator.register("cancelled", boundary({prepareClose: async () => false, commit}));
    coordinator.register("saving", boundary({prepareClose: async () => ({ok: false, message: "正在保存"}), commit}));
    await expect(coordinator.close("cancelled")).resolves.toBe(false);
    expect(notifyError).not.toHaveBeenCalled();
    await expect(coordinator.close("saving")).resolves.toBe(false);
    expect(notifyError).toHaveBeenCalledWith(expect.stringContaining("正在保存"));
    expect(commit).not.toHaveBeenCalled();
  });

  it("commits once on success and deduplicates concurrent closes", async () => {
    const coordinator = new ReaderCloseCoordinator();
    const commit = vi.fn();
    coordinator.register("tab", boundary({prepareClose: async () => ({ok: true}), commit}));
    const [first, second] = await Promise.all([coordinator.close("tab"), coordinator.close("tab")]);
    expect([first, second]).toEqual([true, true]);
    expect(commit).toHaveBeenCalledOnce();
  });
});
