// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {getAppRuntime, selectAppRuntime, type AppRuntime} from "../../runtime/appRuntime";
import {getOptionalCapabilityProviders} from "../../public/domainCapabilities";
import type {NoteEmbedProvider} from "@research-assistant/workbench-sdk/domain-capabilities";
import {provideCapabilityService} from "../../runtime/plugins/capabilityServices";
import {loadNoteEmbedSources, noteEmbedDisplayOf} from "./noteEmbeds";

let previous: AppRuntime;
beforeEach(() => {
  previous = {...getAppRuntime(), storage: getAppRuntime().storage};
  selectAppRuntime({mode: "browser", storage: getAppRuntime().storage, gateways: {}, dispose() {}});
});
afterEach(() => selectAppRuntime(previous));
const provide = (pluginId: string, kinds: NoteEmbedProvider["kinds"], available: () => boolean = () => true) =>
  provideCapabilityService({id: "note.embeds", version: 1, pluginId, packageKey: undefined, service: {kinds}, available});

it("gives each kind to the first provider that names it, in activation order", async () => {
  provide("first", async () => [{kind: "diagram", title: "图稿"}]);
  provide("second", async () => [{kind: "diagram", title: "重复的图稿"}, {kind: "chart", title: "图表", menu: {subtext: "插入图表"}}]);
  const sources = await loadNoteEmbedSources();
  expect(sources.map(source => [source.kind, source.title, source.pluginId])).toEqual([["diagram", "图稿", "first"], ["chart", "图表", "second"]]);
  expect(sources[1]!.menu).toEqual({subtext: "插入图表"});
  // Each kind keeps the service of the plugin that offered it.
  const live = getOptionalCapabilityProviders<NoteEmbedProvider>("note.embeds", 1);
  expect(live.map(provider => provider.pluginId)).toEqual(["first", "second"]);
  expect(sources[0]!.provider).toBe(live[0]!.service);
  expect(sources[1]!.provider).toBe(live[1]!.service);
});

it("leaves out what a note could not store", async () => {
  provide("owner", async () => [{kind: "Diagram", title: "大写"}, {kind: "1chart", title: "数字开头"}, {kind: "x".repeat(65), title: "过长"},
    {kind: "ok", title: "  "}, {kind: "fine", title: "可用"}]);
  expect((await loadNoteEmbedSources()).map(source => source.kind)).toEqual(["fine"]);
});

it("skips only the provider whose kinds cannot be read", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  provide("broken", async () => { throw new Error("plugin_transport_closed"); });
  provide("working", async () => [{kind: "diagram", title: "图稿"}]);
  try {
    expect((await loadNoteEmbedSources()).map(source => source.pluginId)).toEqual(["working"]);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toBe("note_embed_kinds_unavailable: broken");
  } finally { warn.mockRestore(); }
});

it("offers nothing while no provider is live", async () => {
  expect(await loadNoteEmbedSources()).toEqual([]);
  provide("gone", async () => [{kind: "diagram", title: "图稿"}], () => false);
  expect(await loadNoteEmbedSources()).toEqual([]);
});

it("reads the display a provider chose, and treats one it got wrong as absent", () => {
  const image = new Blob(["webp"], {type: "image/webp"}), thumbnail = new Blob(["png"], {type: "image/png"});
  expect(noteEmbedDisplayOf({form: "preview", image, width: 1600, height: 900}))
    .toEqual({form: "preview", image, width: 1600, height: 900});
  // Resizing is the provider's to allow; anything but a clear yes is no.
  expect(noteEmbedDisplayOf({form: "preview", image, width: 1600, height: 900, resizable: true}))
    .toEqual({form: "preview", image, width: 1600, height: 900, resizable: true});
  expect(noteEmbedDisplayOf({form: "preview", image, width: 1600, height: 900, resizable: "yes"}))
    .toEqual({form: "preview", image, width: 1600, height: 900});
  expect(noteEmbedDisplayOf({form: "card", thumbnail})).toEqual({form: "card", thumbnail});
  expect(noteEmbedDisplayOf({form: "card"})).toEqual({form: "card"});
  // A plugin is another package: what it returns is read as unknown.
  for (const wrong of [undefined, null, "preview", {}, {form: "hologram"},
    {form: "preview", width: 1600, height: 900}, {form: "preview", image: "data:image/webp;base64,AA", width: 1600, height: 900},
    {form: "preview", image, width: -1, height: 900}, {form: "preview", image, width: 1600, height: Number.POSITIVE_INFINITY},
    {form: "preview", image, width: "1600", height: 900}]) {
    expect(noteEmbedDisplayOf(wrong)).toBeUndefined();
  }
  // A card stays a card; a picture that is not one is left out of it.
  expect(noteEmbedDisplayOf({form: "card", thumbnail: "not a picture"})).toEqual({form: "card"});
});
