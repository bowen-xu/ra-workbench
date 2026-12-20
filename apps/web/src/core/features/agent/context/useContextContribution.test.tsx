// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { EMPTY_AGENT_CONTEXT, type AgentContextState } from "@research-assistant/core/agent";
import type { AgentContextGateway } from "../../../services/agentContextGateway";
import { selectAppStorage } from "../../../runtime/appStorage";
import { writeConversationContext } from "./contextStorage";
import { useContextContribution } from "./useContextContribution";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let dispose: (() => Promise<void>) | undefined;
const values = new Map<string, string>();
const storage: Storage = {
  get length() { return values.size; },
  key: index => [...values.keys()][index] ?? null,
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => { values.set(key, value); },
  removeItem: key => { values.delete(key); },
  clear: () => values.clear(),
};

afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  storage.clear();
  document.body.innerHTML = "";
});

it("passes inheritedContext to AgentContextControl, locks controls, and makes flush a noop", async () => {
  selectAppStorage(storage);
  const inherited = {
    parentConversationId: "parent-conv-1",
    restricted: true,
    reason: "子任务继承父对话上下文（只读）",
  };
  const savedState: AgentContextState = {
    ...EMPTY_AGENT_CONTEXT,
    persistent: [{ label: "Sample", resource: { kind: "note", resourceId: "00000000-0000-4000-8000-000000000001" } }],
  };
  const readConfiguration = vi.fn(async () => ({ revision: 2, state: savedState, inherited }));
  const saveConfiguration = vi.fn(async () => {
    throw new Error("AGENT_CONTEXT_READ_ONLY");
  });
  const gateway = { readConfiguration, saveConfiguration } as unknown as AgentContextGateway;

  let hook!: ReturnType<typeof useContextContribution>;
  function Harness() {
    hook = useContextContribution("child-conv-1", false, undefined, undefined, false, gateway);
    return <div>{hook.controls}</div>;
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => act(async () => root.unmount());

  await act(async () => root.render(<Harness />));

  expect(hook.ready).toBe(true);
  expect(hook.inherited).toEqual(inherited);
  expect(hook.controls?.props.inheritedContext).toEqual(inherited);
  expect(hook.controls?.props.disabled).toBe(true);

  await expect(hook.flush()).resolves.toBeUndefined();
  expect(saveConfiguration).not.toHaveBeenCalled();
});

it("skips redundant flush saves when context is clean and saves only when dirty", async () => {
  selectAppStorage(storage);
  const initialState: AgentContextState = {
    ...EMPTY_AGENT_CONTEXT,
    persistent: [{ label: "Note A", resource: { kind: "note", resourceId: "00000000-0000-4000-8000-000000000001" } }],
  };
  const dirtyState: AgentContextState = {
    ...EMPTY_AGENT_CONTEXT,
    persistent: [{ label: "Note B", resource: { kind: "note", resourceId: "00000000-0000-4000-8000-000000000002" } }],
  };
  const readConfiguration = vi.fn(async () => ({ revision: 3, state: initialState }));
  const saveConfiguration = vi.fn(async (_id: string, revision: number, state: AgentContextState) => ({
    revision: revision + 1,
    state,
  }));
  const gateway = { readConfiguration, saveConfiguration } as unknown as AgentContextGateway;

  let hook!: ReturnType<typeof useContextContribution>;
  function Harness() {
    hook = useContextContribution("conv-clean-1", false, undefined, undefined, false, gateway);
    return <div>{hook.controls}</div>;
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => act(async () => root.unmount());

  await act(async () => root.render(<Harness />));
  expect(hook.ready).toBe(true);

  // Clean state: flush must be a noop.
  await act(async () => { await hook.flush(); });
  expect(saveConfiguration).not.toHaveBeenCalled();

  // Out-of-band storage update makes local state dirty: flush persists once.
  await act(async () => { writeConversationContext("conv-clean-1", dirtyState); });
  await act(async () => { await hook.flush(); });
  expect(saveConfiguration).toHaveBeenCalledTimes(1);
  expect(saveConfiguration).toHaveBeenCalledWith("conv-clean-1", 3, dirtyState);

  // Subsequent flush on now-clean state is again a noop.
  await act(async () => { await hook.flush(); });
  expect(saveConfiguration).toHaveBeenCalledTimes(1);
});

it("keeps pending conversation context local until persisted, then seeds cleanly on activation", async () => {
  selectAppStorage(storage);
  const pendingState: AgentContextState = {
    ...EMPTY_AGENT_CONTEXT,
    persistent: [{
      label: "Sample Group",
      resource: {
        kind: "noteGroup",
        resourceId: "b098001a-dcb1-4452-b9be-ec327df208aa",
        parts: [],
        newMemberAccess: "readWrite",
        groupAccess: "readWrite",
      },
    }],
  };
  let stored: { revision: number; state: AgentContextState } | null = null;
  const readConfiguration = vi.fn(async () => stored);
  const saveConfiguration = vi.fn(async (_id: string, revision: number, state: AgentContextState) => {
    stored = { revision: revision + 1, state };
    return stored;
  });
  const gateway = { readConfiguration, saveConfiguration } as unknown as AgentContextGateway;

  let hook!: ReturnType<typeof useContextContribution>;
  function Harness({ pending }: { readonly pending: boolean }) {
    hook = useContextContribution("d22fafe1-f3cd-4b59-a3e7-d23557467b66", false, undefined, undefined, pending, gateway);
    return <div>{hook.controls}</div>;
  }

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => act(async () => root.unmount());

  await act(async () => root.render(<Harness pending={true} />));
  expect(hook.ready).toBe(true);

  // Auto-context or manual selection while pending must NOT hit backend storage.
  await act(async () => { await hook.change(pendingState); });
  await act(async () => { await hook.flush(); });
  expect(saveConfiguration).not.toHaveBeenCalled();
  expect(readConfiguration).not.toHaveBeenCalled();
  expect(hook.context).toEqual(pendingState);

  // Once conversation is created (pending -> false), startup seeds the draft once cleanly.
  await act(async () => root.render(<Harness pending={false} />));
  expect(hook.ready).toBe(true);
  expect(hook.recovery).toBeNull();
  expect(saveConfiguration).toHaveBeenCalledTimes(1);
  expect(saveConfiguration).toHaveBeenCalledWith("d22fafe1-f3cd-4b59-a3e7-d23557467b66", 0, pendingState);
  expect(hook.context).toEqual(pendingState);
});
