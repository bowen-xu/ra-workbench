import type {NotePageId} from "@research-assistant/core/notes";
import type {
  CloseBoundaryOperationOptions, CloseBoundarySurface, ClosePrepareOutcome, ClosePrepareScope,
  ReaderCloseBoundary as PublicReaderCloseBoundary, ReaderClosePort, WorkspaceView,
} from "@research-assistant/workbench-sdk/workbench";
import {notify} from "../services/notifications";

export type {CloseBoundarySurface, ClosePrepareOutcome, ClosePrepareScope, CloseBoundaryOperationOptions} from "@research-assistant/workbench-sdk/workbench";

/** The SDK boundary plus the host-only note page barrier. */
export interface ReaderCloseBoundary extends PublicReaderCloseBoundary {
  readonly preparePage?: (pageId: NotePageId) => Promise<boolean>;
}

/** Default wait for a non-destructive view switch. Leaving never unmounts a
 * view, so after this budget the switch proceeds and pending saves continue in
 * their own session, which keeps reporting its status. */
export const LEAVE_VIEW_BUDGET_MS = 250;

type Normalized = {readonly ok: true} | {readonly ok: false; readonly message: string | undefined};

/** `true`/`{ok: true}` passes; `false`/`{ok: false}` and rejections veto. */
export function normalizeCloseOutcome(outcome: ClosePrepareOutcome): Normalized {
  if (outcome === true) return {ok: true};
  if (outcome === false) return {ok: false, message: undefined};
  return outcome.ok ? {ok: true} : {ok: false, message: outcome.message};
}

function reasonMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "没有可用的原始错误信息";
}

async function settle(run: () => ClosePrepareOutcome | Promise<ClosePrepareOutcome>): Promise<Normalized> {
  try { return normalizeCloseOutcome(await run()); }
  catch (reason) { return {ok: false, message: reasonMessage(reason)}; }
}

/**
 * Compatibility rules for boundaries registered without `surface` (legacy):
 * - `leaveView` runs a legacy boundary only while it reports `isActive()`, i.e.
 *   it is the focused owner in the view being left. Inactive legacy boundaries
 *   belong to hidden retained views and are never asked to block a switch.
 * - Destructive scopes `all`, `view` and `plugin` conservatively include every
 *   legacy boundary, because its owner is unknown. `tab` matches only by id.
 * - For `closeActive`, a legacy boundary ranks after tabs and before views.
 * Declared `view`/`tab` surfaces without `pluginId` are host-owned and never
 * match a `plugin` scope; plugin boundaries that declare a surface must name
 * their plugin. A `floating` surface without `pluginId` may embed plugin
 * content, so every `plugin` scope conservatively includes it.
 */
function participatesInLeave(boundary: ReaderCloseBoundary, viewId: WorkspaceView): boolean {
  const surface = boundary.surface;
  if (surface === undefined) return boundary.isActive();
  return (surface.kind === "view" || surface.kind === "tab") && surface.viewId === viewId;
}

function matchesScope(id: string, boundary: ReaderCloseBoundary, scope: ClosePrepareScope): boolean {
  const surface: CloseBoundarySurface | undefined = boundary.surface;
  switch (scope.kind) {
    case "all": return true;
    case "tab": return id === scope.id || (surface?.kind === "tab" && surface.tabId === scope.id);
    case "view": return surface === undefined || ((surface.kind === "view" || surface.kind === "tab") && surface.viewId === scope.viewId);
    case "plugin": return surface === undefined || ("pluginId" in surface && surface.pluginId !== undefined
      ? surface.pluginId === scope.pluginId : surface.kind === "floating");
  }
}

/** Cmd+W priority: floating > tab > legacy > view > shortcut fallback. */
function closePriority(boundary: ReaderCloseBoundary): number {
  switch (boundary.surface?.kind) {
    case "floating": return 0;
    case "tab": return 1;
    case undefined: return 2;
    case "view": return 3;
    case "shortcut-fallback": return 4;
  }
}

function scopeLabel(scope: ClosePrepareScope): string {
  switch (scope.kind) {
    case "all": return "全部";
    case "tab": return `标签 ${scope.id}`;
    case "view": return `视图 ${scope.viewId}`;
    case "plugin": return `插件 ${scope.pluginId}`;
  }
}

/** The single host instance behind the SDK `ReaderClosePort`. */
export class ReaderCloseCoordinator implements ReaderClosePort {
  readonly #boundaries = new Map<string, ReaderCloseBoundary>();
  readonly #closing = new Map<string, Promise<boolean>>();

  register(id: string, boundary: ReaderCloseBoundary): () => void {
    // Re-registration moves the owner to the end so ties resolve to the newest.
    this.#boundaries.delete(id);
    this.#boundaries.set(id, boundary);
    return () => {
      if (this.#boundaries.get(id) === boundary) this.#boundaries.delete(id);
    };
  }

  /** Destructive close of one boundary. The boundary owns its own dialogs, so
   * a bare veto (a user cancelling a save prompt) stays silent; a veto with a
   * message is reported. */
  async close(id: string): Promise<boolean> {
    const existing = this.#closing.get(id);
    if (existing !== undefined) return existing;
    const boundary = this.#boundaries.get(id);
    if (boundary === undefined) return false;
    const operation = (async () => {
      const outcome = await settle(() => (boundary.prepareClose ?? boundary.prepare)());
      if (!outcome.ok) {
        if (outcome.message) notify.error(`close_boundary_failed：${id}：${outcome.message}`);
        return false;
      }
      boundary.commit();
      return true;
    })().finally(() => this.#closing.delete(id));
    this.#closing.set(id, operation);
    return operation;
  }

  async closeActive(): Promise<boolean> {
    let selected: [string, ReaderCloseBoundary] | undefined;
    for (const entry of [...this.#boundaries].reverse()) {
      if (!entry[1].isActive()) continue;
      if (selected === undefined || closePriority(entry[1]) < closePriority(selected[1])) selected = entry;
    }
    return selected === undefined ? false : this.close(selected[0]);
  }

  hasActive(): boolean {
    return [...this.#boundaries.values()].some(boundary => boundary.isActive());
  }

  /**
   * Non-destructive switch away from `viewId`. Only `view`/`tab` boundaries of
   * that view take part (plus active legacy ones); other hidden views and
   * floating windows are untouched. Boundaries run concurrently. `onLeaveView`
   * is preferred; otherwise `prepare` runs under the budget. Timeout or abort
   * lets the switch proceed; only an explicit failure within the budget vetoes,
   * and it is always reported.
   */
  async leaveView(viewId: WorkspaceView, options: {readonly signal?: AbortSignal; readonly budgetMs?: number} = {}): Promise<boolean> {
    const {signal, budgetMs = LEAVE_VIEW_BUDGET_MS} = options;
    if (signal?.aborted) return true;
    const participants = [...this.#boundaries].filter(([, boundary]) => participatesInLeave(boundary, viewId));
    if (participants.length === 0) return true;
    const waiting = new AbortController();
    const stopWaiting = () => waiting.abort(signal?.reason);
    signal?.addEventListener("abort", stopWaiting, {once: true});
    const timer = setTimeout(() => waiting.abort(new Error(`close_leave_budget_exceeded: ${viewId}`)), Math.max(0, budgetMs));
    const failures: {readonly id: string; readonly message: string | undefined}[] = [];
    try {
      const runs = participants.map(([id, boundary]) => settle(() => boundary.onLeaveView
        ? boundary.onLeaveView({signal: waiting.signal})
        : boundary.prepare({signal: waiting.signal})).then(outcome => {
        if (!outcome.ok && !waiting.signal.aborted) failures.push({id, message: outcome.message});
      }));
      await Promise.race([Promise.all(runs), new Promise<void>(resolve => {
        if (waiting.signal.aborted) resolve();
        else waiting.signal.addEventListener("abort", () => resolve(), {once: true});
      })]);
      // A newer navigation superseded this one; it repeats the check itself.
      if (signal?.aborted) return true;
      for (const failure of failures) {
        notify.error(`close_leave_vetoed：${failure.id}：${failure.message ?? "切换前未能完成本地暂存，已留在当前视图，内容仍保留。"}`);
      }
      return failures.length === 0;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stopWaiting);
      // Tell still-running boundaries the host stopped waiting. Their durable
      // saves continue in their own sessions.
      if (!waiting.signal.aborted) waiting.abort(new Error(`close_leave_settled: ${viewId}`));
    }
  }

  /** Destructive-close preparation limited to `scope`. Waits for every matching
   * boundary (concurrently); an abort cancels silently; failures are reported. */
  async prepareScope(scope: ClosePrepareScope, options: CloseBoundaryOperationOptions = {}): Promise<boolean> {
    const {signal} = options;
    if (signal?.aborted) return false;
    // Preparation can publish state and replace a host's registration. Capture
    // the owners once so an awaited operation cannot extend its own iteration.
    const participants = [...this.#boundaries].filter(([id, boundary]) => matchesScope(id, boundary, scope));
    const outcomes = await Promise.all(participants.map(async ([id, boundary]) =>
      ({id, outcome: await settle(() => boundary.prepare(signal ? {signal} : undefined))})));
    if (signal?.aborted) return false;
    const failures = outcomes.filter(entry => !entry.outcome.ok);
    for (const {id, outcome} of failures) {
      const message = outcome.ok ? undefined : outcome.message;
      notify.error(`close_prepare_failed：${scopeLabel(scope)} / ${id}：${message ?? "尚未完成保存或存在未解决的冲突，操作已取消，内容已保留。"}`);
    }
    return failures.length === 0;
  }

  /** Compatibility alias of `prepareScope({kind: "all"})`. */
  prepareAll(options: CloseBoundaryOperationOptions = {}): Promise<boolean> {
    return this.prepareScope({kind: "all"}, options);
  }

  /** Ask every document owner for this page, including hidden retained tabs. */
  async preparePage(pageId: NotePageId): Promise<boolean> {
    for (const boundary of [...this.#boundaries.values()]) {
      if (boundary.preparePage && !await boundary.preparePage(pageId)) return false;
    }
    return true;
  }
}

let coordinator: ReaderCloseCoordinator | undefined;

export function getReaderCloseCoordinator(): ReaderCloseCoordinator {
  coordinator ??= new ReaderCloseCoordinator();
  return coordinator;
}
