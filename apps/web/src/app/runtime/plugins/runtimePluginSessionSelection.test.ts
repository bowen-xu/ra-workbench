import {describe, expect, it, vi} from "vitest";
import type {ConversationBindingWithProvider} from "../../../core/public/agentConversations/readConversationBindings";
import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import type {RuntimePluginStatus, RuntimePluginState} from "./runtimePluginWorkbench";
import {selectRuntimePluginSession} from "./runtimePluginSessionSelection";

const key = "a".repeat(64), anotherKey = "b".repeat(64);
function binding(overrides: Partial<ConversationBindingWithProvider> = {}): ConversationBindingWithProvider {
  return {kind: "example.graph", resourceId: "opaque:resource/Ω", provider: {pluginId: "example", packageKey: key}, ...overrides};
}
function instance(overrides: Partial<RuntimePluginStatus> = {}): RuntimePluginStatus {
  return {pluginId: "example", packageKey: key, entryUrl: "/unrelated/entry.js", version: "1.0.0",
    provides: [], state: "ready", ...overrides};
}
function registration(overrides: Partial<RegisteredPluginView> = {}): RegisteredPluginView {
  return {key: "plugin:example/graph", pluginId: "example", id: "graph", title: "Graph", render: () => null,
    sessions: [{kind: "example.graph", Session: () => null}], ...overrides};
}

describe("initial plugin session selection", () => {
  it("distinguishes an unbound conversation from a binding with no verified provider", () => {
    expect(selectRuntimePluginSession([], [registration()], [instance()])).toEqual({state: "unbound"});
    expect(selectRuntimePluginSession([binding({provider: null})], [registration()], [instance()]))
      .toEqual({state: "unavailable", reason: "provider_unavailable"});
  });

  it("returns the exact opaque binding and registration without mounting either contributed component", () => {
    const Session = vi.fn(() => null), Runtime = vi.fn(() => null);
    const view = registration({sessions: [{kind: "example.graph", Session}], sessionOwner: {Runtime}});
    const bound = binding();
    const selected = selectRuntimePluginSession([bound], [view], [instance()]);
    expect(selected.state).toBe("ready");
    if (selected.state !== "ready") throw new Error("Expected the verified session");
    expect(selected.binding).toBe(bound);
    expect(selected.binding.resourceId).toBe("opaque:resource/Ω");
    expect(selected.registration).toBe(view);
    expect(selected.session).toBe(view.sessions![0]);
    expect(Session).not.toHaveBeenCalled();
    expect(Runtime).not.toHaveBeenCalled();
  });

  it("permits a self-contained session without inventing an owner", () => {
    const selected = selectRuntimePluginSession([binding()], [registration()], [instance()]);
    expect(selected.state).toBe("ready");
    if (selected.state !== "ready") throw new Error("Expected the self-contained session");
    expect(selected.registration.sessionOwner).toBeUndefined();
  });

  it("matches the explicit kind and provider independently of editor and view order", () => {
    const decoy = registration({id: "editor", key: "plugin:other/editor", pluginId: "other", sourceRole: "editor"});
    const wrongKind = registration({id: "another", sessions: [{kind: "example.other", Session: () => null}]});
    const target = registration();
    for (const views of [[decoy, wrongKind, target], [target, wrongKind, decoy]]) {
      const selected = selectRuntimePluginSession([binding()], views, [instance({pluginId: "other"}), instance()]);
      expect(selected.state).toBe("ready");
      if (selected.state !== "ready") throw new Error("Expected the explicitly contributed session");
      expect(selected.registration).toBe(target);
    }
  });

  it("refuses several bindings in either order even when only one has a ready provider", () => {
    const first = binding(), second = binding({kind: "another.kind", provider: null});
    for (const bindings of [[first, second], [second, first]])
      expect(selectRuntimePluginSession(bindings, [registration()], [instance()]))
        .toEqual({state: "ambiguous", reason: "multiple_bindings"});
  });

  it("reports a missing instance without borrowing another plugin's matching content key", () => {
    expect(selectRuntimePluginSession([binding()], [registration()], [instance({pluginId: "other"})]))
      .toEqual({state: "unavailable", reason: "instance_missing"});
  });

  it("refuses a Preview instance without a key even when its entry URL contains the expected key", () => {
    const preview = instance({entryUrl: "/plugins/" + key + "/entry.js"});
    const {packageKey: _packageKey, ...withoutKey} = preview;
    expect(selectRuntimePluginSession([binding()], [registration()], [withoutKey]))
      .toEqual({state: "unavailable", reason: "package_key_missing"});
  });

  it("rejects malformed identities and a replacement package under the same plugin ID", () => {
    expect(selectRuntimePluginSession([binding()], [registration()], [instance({packageKey: anotherKey})]))
      .toEqual({state: "unavailable", reason: "package_key_mismatch"});
    expect(selectRuntimePluginSession([binding({provider: {pluginId: "example", packageKey: "preview"}})],
      [registration()], [instance({packageKey: "preview"})]))
      .toEqual({state: "unavailable", reason: "package_key_invalid"});
  });

  it.each<RuntimePluginState>(["discovered", "activating", "failed", "deactivating", "disabled"])(
    "refuses initial admission while the package is %s", state => {
      expect(selectRuntimePluginSession([binding()], [registration()], [instance({state})]))
        .toEqual({state: "unavailable", reason: "plugin_not_ready"});
    });

  it("refuses duplicate instances without selecting the first matching identity", () => {
    expect(selectRuntimePluginSession([binding()], [registration()], [instance(), instance({packageKey: anotherKey})]))
      .toEqual({state: "ambiguous", reason: "multiple_instances"});
  });

  it("refuses duplicate session declarations across views and within one view", () => {
    const first = registration(), second = registration({id: "second", key: "plugin:example/second"});
    expect(selectRuntimePluginSession([binding()], [first, second], [instance()]))
      .toEqual({state: "ambiguous", reason: "multiple_sessions"});
    expect(selectRuntimePluginSession([binding()], [registration({sessions: [...first.sessions!, ...first.sessions!]})], [instance()]))
      .toEqual({state: "ambiguous", reason: "multiple_sessions"});
  });

  it("keeps an absent kind unavailable instead of falling back to the legacy writing role", () => {
    const {sessions: _sessions, ...legacy} = registration({sourceRole: "editor", writing: {Runtime: () => null, Session: () => null}});
    expect(selectRuntimePluginSession([binding()], [legacy], [instance()]))
      .toEqual({state: "unavailable", reason: "session_missing"});
    expect(selectRuntimePluginSession([binding({kind: "Example.Graph"})], [registration()], [instance()]))
      .toEqual({state: "unavailable", reason: "session_missing"});
  });
});
