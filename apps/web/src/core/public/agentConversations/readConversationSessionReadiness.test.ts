import {beforeEach, expect, it, vi} from "vitest";
import {readConversationSessionReadiness} from "./readConversationSessionReadiness";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../runtime/platformCore", () => ({invoke: call}));
beforeEach(() => call.mockReset());

it("unwraps the Core bindings envelope without turning declared providers into data readiness", async () => {
  const provider = {pluginId: "sample", packageKey: "a".repeat(64)};
  const rows = [
    ...["ready", "notPrepared", "refused", "identityMismatch"].map(data =>
      ({kind: "sample.item", resourceId: data, resolution: "provider", provider, data})),
    ...["core", "missing", "conflict", "unknown"].map(resolution =>
      ({kind: "sample.item", resourceId: resolution, resolution, provider: null, data: null})),
  ];
  call.mockResolvedValueOnce({bindings: rows});
  await expect(readConversationSessionReadiness("conversation")).resolves.toEqual(rows);
  expect(call).toHaveBeenCalledExactlyOnceWith("agent_read_conversation_session_readiness", {conversationId: "conversation"});
});

it("accepts an actually empty binding list", async () => {
  call.mockResolvedValueOnce({bindings: []});
  await expect(readConversationSessionReadiness("conversation")).resolves.toEqual([]);
});

it("propagates declared and transport failures without substituting an empty or legacy result", async () => {
  for (const failure of ["notFound", {code: "sample_refused", message: "Synthetic refusal"}, new Error("Core unavailable")]) {
    call.mockRejectedValueOnce(failure);
    await expect(readConversationSessionReadiness("conversation")).rejects.toBe(failure);
  }
});

it("rejects a missing or non-array bindings response", async () => {
  for (const response of [null, undefined, [], {}, {bindings: null}, {bindings: {}}, {bindings: "[]"}]) {
    call.mockResolvedValueOnce(response);
    await expect(readConversationSessionReadiness("conversation")).rejects.toMatchObject({code: "conversation_session_readiness_invalid"});
  }
});

it("rejects invalid provider/data pairs rather than inventing a ready target", async () => {
  const provider = {pluginId: "sample", packageKey: "a".repeat(64)};
  const base = {kind: "sample.item", resourceId: "item", resolution: "provider", provider, data: "ready"};
  const invalid = [null, [], {...base, kind: null}, {...base, resourceId: null}, {...base, resolution: "other"},
    {...base, provider: null}, {...base, provider: {pluginId: "sample"}}, {...base, data: null}, {...base, data: "other"},
    {...base, resolution: "unknown"}, {...base, resolution: "missing", provider: null},
    {...base, resolution: "core", data: null}, {...base, resolution: "conflict", provider: null, data: undefined}];
  for (const row of invalid) {
    call.mockResolvedValueOnce({bindings: [row]});
    await expect(readConversationSessionReadiness("conversation")).rejects.toMatchObject({code: "conversation_session_readiness_invalid"});
  }
});
