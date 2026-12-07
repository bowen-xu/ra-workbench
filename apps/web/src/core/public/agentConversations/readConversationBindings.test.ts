import {expect, it, vi} from "vitest";
import {readConversationBindings, readConversationBindingResolutions} from "./readConversationBindings";

const call = vi.hoisted(() => vi.fn());
vi.mock("../../runtime/platformCore", () => ({invoke: call}));

it("passes the conversation identity to the desktop command and returns its provider snapshot", async () => {
  const rows = [{kind: "example", resourceId: "item", provider: {pluginId: "example", packageKey: "a".repeat(64)}}];
  call.mockResolvedValueOnce({bindings: rows});
  await expect(readConversationBindings("conversation")).resolves.toEqual(rows);
  expect(call).toHaveBeenCalledWith("agent_read_conversation_bindings", {conversationId: "conversation"});
});

it("returns the detailed startup snapshot without treating unknown as missing", async () => {
  const rows = [{kind:"example",resourceId:"item",status:"unknown",provider:null}];
  call.mockResolvedValueOnce({bindings:rows});
  await expect(readConversationBindingResolutions("conversation")).resolves.toEqual(rows);
  expect(call).toHaveBeenCalledWith("agent_read_conversation_binding_resolutions", {conversationId:"conversation"});
});

it("does not turn an unavailable host into an empty binding list", async () => {
  const unavailable = new Error("unavailable");
  call.mockRejectedValueOnce(unavailable);
  await expect(readConversationBindings("conversation")).rejects.toBe(unavailable);
});
