// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  useDeferredActiveSync,
  type DeferredActiveSyncContext,
  type DeferredActiveSyncResult,
} from "./useDeferredActiveSync";

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
});

function mountHost(): Root {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  return root;
}

it("coalesces revision invalidations while hidden and syncs once on activation with relevance filtering", async () => {
  const r = mountHost();
  const calls: string[] = [];
  let relevant = false;

  function Harness({ active, revision }: { readonly active: boolean; readonly revision: number }) {
    useDeferredActiveSync({
      active,
      revision,
      syncOnMount: false,
      isRelevant: () => relevant,
      sync: ({ reason }) => { calls.push(`${revision}:${reason}`); },
    });
    return null;
  }

  await act(async () => r.render(<Harness active={false} revision={0} />));
  expect(calls).toEqual([]);

  // Irrelevant revision bump while hidden does not mark dirty.
  relevant = false;
  await act(async () => r.render(<Harness active={false} revision={1} />));
  await act(async () => r.render(<Harness active revision={1} />));
  expect(calls).toEqual([]);

  // Multiple relevant revision bumps while hidden coalesce into a single sync upon activation.
  await act(async () => r.render(<Harness active={false} revision={1} />));
  relevant = true;
  await act(async () => r.render(<Harness active={false} revision={2} />));
  await act(async () => r.render(<Harness active={false} revision={3} />));
  expect(calls).toEqual([]);

  await act(async () => r.render(<Harness active revision={3} />));
  expect(calls).toEqual(["3:revision"]);
});

it("serializes in-flight async syncs, aborts and re-dirties on deactivation, and handles key changes cleanly", async () => {
  const r = mountHost();
  const resolvers: Array<{ resolve: () => void; signal: AbortSignal; key: string; events: readonly string[] }> = [];
  let emitEvent!: (event?: string) => void;
  const subscribe = vi.fn((invalidate: (event?: string) => void) => {
    emitEvent = invalidate;
    return () => undefined;
  });

  function Harness({ active, itemKey }: { readonly active: boolean; readonly itemKey: string }) {
    useDeferredActiveSync<string>({
      active,
      key: itemKey,
      subscribe,
      isRelevant: (event) => event === undefined || event !== "ignored",
      sync: (ctx: DeferredActiveSyncContext<string>) => new Promise<void>((resolve) => {
        resolvers.push({ resolve, signal: ctx.signal, key: itemKey, events: [...ctx.events] });
      }),
    });
    return null;
  }

  // Mount active -> first sync starts.
  await act(async () => r.render(<Harness active itemKey="a" />));
  expect(resolvers).toHaveLength(1);
  expect(resolvers[0]!.key).toBe("a");

  // Push events while first sync is in flight: ignored filtered out, relevant queued, no concurrent 2nd sync yet.
  await act(async () => {
    emitEvent("ignored");
    emitEvent("ev-1");
    emitEvent("ev-2");
  });
  expect(resolvers).toHaveLength(1);

  // Resolving first sync immediately launches a single coalesced second sync with [ev-1, ev-2].
  await act(async () => {
    resolvers[0]!.resolve();
    await Promise.resolve();
  });
  expect(resolvers).toHaveLength(2);
  expect(resolvers[1]!.events).toEqual(["ev-1", "ev-2"]);

  // Deactivating while second sync is in flight aborts it and re-dirties with its uncompleted events.
  await act(async () => r.render(<Harness active={false} itemKey="a" />));
  expect(resolvers[1]!.signal.aborted).toBe(true);

  // An extra event arrives while hidden.
  await act(async () => { emitEvent("ev-3"); });
  expect(resolvers).toHaveLength(2);

  // Re-activating retries with coalesced [ev-1, ev-2, ev-3].
  await act(async () => r.render(<Harness active itemKey="a" />));
  expect(resolvers).toHaveLength(3);
  expect(resolvers[2]!.events).toEqual(["ev-1", "ev-2", "ev-3"]);

  // Switching key aborts old in-flight sync and immediately starts a fresh sync for key "b" without old events.
  await act(async () => r.render(<Harness active itemKey="b" />));
  expect(resolvers[2]!.signal.aborted).toBe(true);
  expect(resolvers).toHaveLength(4);
  expect(resolvers[3]!.key).toBe("b");
  expect(resolvers[3]!.events).toEqual([]);
});

it("cleans up async subscribe disposers that resolve after unmount and supports manual invalidate/clearDirty", async () => {
  const r = mountHost();
  let resolveUnsub!: (stop: () => void) => void;
  const stop = vi.fn();
  const subscribe = vi.fn(() => new Promise<() => void>((resolve) => { resolveUnsub = resolve; }));
  const sync = vi.fn();
  let handle!: DeferredActiveSyncResult<string>;

  function Harness({ active }: { readonly active: boolean }) {
    handle = useDeferredActiveSync<string>({
      active,
      syncOnMount: false,
      subscribe,
      sync,
    });
    return null;
  }

  await act(async () => r.render(<Harness active={false} />));
  await act(async () => handle.invalidate("manual-1"));
  expect(sync).not.toHaveBeenCalled();

  // clearDirty suppresses the pending manual invalidation before activation.
  await act(async () => handle.clearDirty());
  await act(async () => r.render(<Harness active />));
  expect(sync).not.toHaveBeenCalled();

  await act(async () => handle.invalidate("manual-2"));
  expect(sync).toHaveBeenCalledTimes(1);

  // Unmount before async subscribe resolves -> disposer is called immediately once resolved.
  await act(async () => r.unmount());
  root = undefined;
  await act(async () => {
    resolveUnsub(stop);
    await Promise.resolve();
  });
  expect(stop).toHaveBeenCalledOnce();
});
