import {expect, it} from "vitest";
import {resolveBuiltinPlugins} from "@research-assistant/workbench-sdk/composition";
import {coreCapabilities, desktopCoreCapabilities} from "./coreCapabilities";

const exact = "core.plugin-transport.exact-json";
const background = "core.plugin-background-work";
const transforms = "core.plugin-model-transforms";
it("admits file-result consumers only when the desktop capability is present", () => {
  const id = "core.plugin-file-results";
  const plugin = {id: "fixture", apiVersion: 1, dependencies: {required: [], optional: []}, provides: [],
    consumes: {required: [{id, version: 1, provider: "core"}], optional: []}} as const;
  expect(coreCapabilities.some(value => value.id === id)).toBe(false);
  expect(desktopCoreCapabilities.filter(value => value.id === id)).toEqual([{id, version: 1}]);
  expect(() => resolveBuiltinPlugins([plugin], [plugin.id], coreCapabilities)).toThrow();
  expect(resolveBuiltinPlugins([plugin], [plugin.id], desktopCoreCapabilities).activationOrder).toEqual([plugin]);
});
it("advertises exact transport only to the desktop loader and keeps preview's shared capabilities", () => {
  expect(coreCapabilities.some(value => value.id === exact)).toBe(false);
  expect(desktopCoreCapabilities.filter(value => value.id === exact)).toEqual([{id: exact, version: 1}]);
  expect(desktopCoreCapabilities.filter(value => value.id !== exact && value.id !== background && value.id !== transforms && value.id !== "core.plugin-file-results" && value.id !== "core.agent.conversation-bindings" && value.id !== "core.agent.conversation-binding-resolutions")).toEqual(coreCapabilities);
});

it("admits model-transform consumers only with the verified desktop host contract", () => {
  const plugin = {id:"fixture",apiVersion:1,dependencies:{required:[],optional:[]},provides:[],
    consumes:{required:[{id:transforms,version:1,provider:"core"}],optional:[]}} as const;
  expect(coreCapabilities.some(value=>value.id===transforms)).toBe(false);
  expect(desktopCoreCapabilities.filter(value=>value.id===transforms)).toEqual([{id:transforms,version:1}]);
  expect(()=>resolveBuiltinPlugins([plugin],[plugin.id],coreCapabilities)).toThrow();
  expect(()=>resolveBuiltinPlugins([plugin],[plugin.id],desktopCoreCapabilities.filter(value=>value.id!==transforms))).toThrow();
  expect(resolveBuiltinPlugins([plugin],[plugin.id],desktopCoreCapabilities).activationOrder).toEqual([plugin]);
});

it("admits background-work consumers only when the desktop capability is present", () => {
  const plugin = {id:"fixture",apiVersion:1,dependencies:{required:[],optional:[]},provides:[],
    consumes:{required:[{id:background,version:1,provider:"core"}],optional:[]}} as const;
  expect(coreCapabilities.some(value => value.id === background)).toBe(false);
  expect(desktopCoreCapabilities.filter(value => value.id === background)).toEqual([{id:background,version:1}]);
  expect(() => resolveBuiltinPlugins([plugin],[plugin.id],coreCapabilities)).toThrow();
  expect(resolveBuiltinPlugins([plugin],[plugin.id],desktopCoreCapabilities).activationOrder).toEqual([plugin]);
});

it("requires the separate resolution capability before admitting a consumer", () => {
  const id = "core.agent.conversation-binding-resolutions";
  const plugin = {id:"fixture",apiVersion:1,dependencies:{required:[],optional:[]},provides:[],
    consumes:{required:[{id,version:1,provider:"core"}],optional:[]}} as const;
  expect(coreCapabilities.some(value=>value.id===id)).toBe(false);
  expect(()=>resolveBuiltinPlugins([plugin],[plugin.id],desktopCoreCapabilities.filter(value=>value.id!==id))).toThrow();
  expect(resolveBuiltinPlugins([plugin],[plugin.id],desktopCoreCapabilities).activationOrder).toEqual([plugin]);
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
