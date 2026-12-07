import {expect, it} from "vitest";
import {resolveBuiltinPlugins} from "@research-assistant/workbench-sdk/composition";
import {coreCapabilities, desktopCoreCapabilities} from "./coreCapabilities";

const exact = "core.plugin-transport.exact-json";
it("advertises exact transport only to the desktop loader and keeps preview's shared capabilities", () => {
  expect(coreCapabilities.some(value => value.id === exact)).toBe(false);
  expect(desktopCoreCapabilities.filter(value => value.id === exact)).toEqual([{id: exact, version: 1}]);
  expect(desktopCoreCapabilities.filter(value => value.id !== exact && value.id !== "core.agent.conversation-bindings")).toEqual(coreCapabilities);
});
it("rejects an exact-required plugin in preview but admits it on desktop", () => {
  const plugin = {id: "fixture", apiVersion: 1, dependencies: {required: [], optional: []}, provides: [],
    consumes: {required: [{id: exact, version: 1, provider: "core"}], optional: []}} as const;
  expect(() => resolveBuiltinPlugins([plugin], [plugin.id], coreCapabilities)).toThrow();
  expect(resolveBuiltinPlugins([plugin], [plugin.id], desktopCoreCapabilities).activationOrder).toEqual([plugin]);
});

it("advertises conversation binding inspection only on desktop", () => {
  const id = "core.agent.conversation-bindings";
  expect(coreCapabilities.some(value => value.id === id)).toBe(false);
  expect(desktopCoreCapabilities.filter(value => value.id === id)).toEqual([{id, version: 1}]);
});
