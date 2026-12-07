import {afterEach, expect, it, vi} from "vitest";
import type {ReferenceChange, ReferenceLink} from "@research-assistant/workbench-sdk/domain-capabilities";
import {createReferenceNotifier, droppedReferenceMessage, MAX_REFERENCE_LINKS, NAMED_REFERENCE_HOLDERS, registerReferenceHolder} from "./referenceLinks";

const notifications = vi.hoisted(() => ({error: vi.fn()}));
vi.mock("../../services/notifications", () => ({notify: notifications}));

const link = (holderId: string, placementId: string, targetId = "d-1"): ReferenceLink =>
  ({holder: "note", holderId, placementId, targetId});
const change: ReferenceChange = {kind: "diagram", targetId: "d-1", label: "架构草图"};
/** A holder whose answer follows the note's name. */
const holderOf = (answer: (holderId: string) => Promise<"alive" | "gone" | "unavailable">) => {
  const confirm = vi.fn(async (link: ReferenceLink) => answer(link.holderId));
  const receive = vi.fn(async (_link: ReferenceLink) => undefined);
  return {confirm, receive, release: registerReferenceHolder("note", {confirm, receive})};
};
const kept = () => ({confirm: vi.fn(async () => "unavailable" as const), receive: vi.fn(async () => undefined)});

afterEach(() => notifications.error.mockReset());

it("tells a link that stands, keeps one whose holder could not answer, and names one that is gone", async () => {
  const holder = holderOf(async holderId => holderId === "gone" ? "gone" : holderId === "busy" ? "unavailable" : "alive");
  try {
    const delivery = await createReferenceNotifier({admit: () => undefined})
      .notify(change, [link("keep", "b-1"), link("gone", "b-2"), link("busy", "b-3")]);
    expect(delivery).toEqual({delivered: [link("keep", "b-1")], gone: [link("gone", "b-2")], unavailable: [link("busy", "b-3")]});
    // Only the holder of a standing link is told, with the link and the change.
    expect(holder.receive).toHaveBeenCalledExactlyOnceWith(link("keep", "b-1"), change);
    expect(holder.confirm).toHaveBeenCalledTimes(3);
    // One report for the handshake, naming every holder it dropped. A holder
    // that says nothing about its objects is named by its kind and id.
    expect(notifications.error).toHaveBeenCalledExactlyOnceWith(
      droppedReferenceMessage(change, [link("gone", "b-2")], [undefined]), {id: "reference-links-dropped:diagram:d-1"});
    expect(droppedReferenceMessage(change, [link("gone", "b-2")], [undefined])).toBe(
      "reference_links_dropped：架构草图 的 1 条引用已不存在，已从要通知的对象中移除：note gone");
  } finally { holder.release(); }
});

it("reports the dropped links of one notice together, and nothing when every link stands", async () => {
  const holder = holderOf(async holderId => holderId.startsWith("old") ? "gone" : "alive");
  try {
    const notifier = createReferenceNotifier({admit: () => undefined});
    await notifier.notify(change, [link("new", "b-1")]);
    expect(notifications.error).not.toHaveBeenCalled();
    const delivery = await notifier.notify(change, [link("old-1", "b-1"), link("old-2", "b-2"), link("new", "b-1")]);
    expect(delivery.gone).toEqual([link("old-1", "b-1"), link("old-2", "b-2")]);
    expect(notifications.error).toHaveBeenCalledExactlyOnceWith(
      "reference_links_dropped：架构草图 的 2 条引用已不存在，已从要通知的对象中移除：note old-1、note old-2",
      {id: "reference-links-dropped:diagram:d-1"});
    // A change without a label names its content by kind and target.
    expect(droppedReferenceMessage({kind: "diagram", targetId: "d-9"}, [link("old-1", "b-1")], [undefined])).toContain("diagram d-9 的");
  } finally { holder.release(); }
});

it("calls a dropped holder's object what the holder says, each holder once, and counts those past what a report names", async () => {
  const confirm = vi.fn(async (link: ReferenceLink) => link.holderId === "keep" ? "alive" as const : "gone" as const), receive = vi.fn(async () => undefined);
  // One holder's name cannot be read, and it gives none.
  const describe = vi.fn(async (holderId: string) => { if (holderId === "n-6") throw new Error("sql_busy"); return `笔记「${holderId}」`; });
  const release = registerReferenceHolder("note", {confirm, receive, describe});
  try {
    const gone = ["n-1", "n-2", "n-3", "n-4", "n-5", "n-6", "n-7"].flatMap(holderId => [link(holderId, "b-1"), link(holderId, "b-2")]);
    const notifier = createReferenceNotifier({admit: () => undefined});
    const delivery = await notifier.notify(change, [...gone, link("keep", "b-1")]);
    expect(delivery.gone).toHaveLength(14);
    // Five holders are asked, each once; the report names them and counts the rest.
    expect(describe).toHaveBeenCalledTimes(NAMED_REFERENCE_HOLDERS);
    expect(notifications.error).toHaveBeenCalledExactlyOnceWith(
      "reference_links_dropped：架构草图 的 14 条引用已不存在，已从要通知的对象中移除：笔记「n-1」、笔记「n-2」、笔记「n-3」、笔记「n-4」、笔记「n-5」 等 7 处",
      {id: "reference-links-dropped:diagram:d-1"});
    // One holder with several dropped links is named once.
    const two = [link("n-1", "b-1"), link("n-1", "b-2")];
    expect(droppedReferenceMessage(change, two, ["笔记「同一条」", "笔记「同一条」"])).toBe(
      "reference_links_dropped：架构草图 的 2 条引用已不存在，已从要通知的对象中移除：笔记「同一条」");
  } finally { release(); }
});

it("leaves out links to another target and ones that are not well formed", async () => {
  const holder = holderOf(async () => "alive");
  try {
    const delivery = await createReferenceNotifier({admit: () => undefined}).notify(change, [
      link("keep", "b-1"), link("elsewhere", "b-1", "d-2"),
      {holder: "note", holderId: "", placementId: "b-1", targetId: "d-1"}, {holder: "note", holderId: "n-1", targetId: "d-1"},
      null, "link",
    ] as unknown as readonly ReferenceLink[]);
    expect(delivery).toEqual({delivered: [link("keep", "b-1")], gone: [], unavailable: []});
    expect(holder.confirm).toHaveBeenCalledExactlyOnceWith(link("keep", "b-1"), change);
    expect(notifications.error).not.toHaveBeenCalled();
  } finally { holder.release(); }
});

it("counts a holder that failed to take a notice as told, keeps its link, and reports that failure", async () => {
  const confirm = vi.fn(async () => "alive" as const);
  const receive = vi.fn(async (link: ReferenceLink) => { if (link.holderId === "broken") throw new Error("sql_busy：数据库忙。"); });
  const release = registerReferenceHolder("note", {confirm, receive});
  try {
    const delivery = await createReferenceNotifier({admit: () => undefined}).notify(change, [link("broken", "b-1"), link("keep", "b-2")]);
    // The failure of one holder does not keep the next one from being told.
    expect(delivery.delivered).toEqual([link("broken", "b-1"), link("keep", "b-2")]);
    expect(delivery.gone).toEqual([]);
    expect(notifications.error).toHaveBeenCalledExactlyOnceWith(
      "reference_notice_failed：note broken 未能处理 diagram d-1 的更新通知：sql_busy：数据库忙。", {id: "reference-notice:note:broken:d-1"});
  } finally { release(); }
});

it("keeps the link of a holder kind without a handler, and one whose handshake failed", async () => {
  const other = kept();
  other.confirm.mockImplementationOnce(async () => { throw new Error("transport_closed"); });
  const release = registerReferenceHolder("archive", other);
  try {
    const archived = {holder: "archive", holderId: "a-1", placementId: "b-1", targetId: "d-1"} as const;
    const delivery = await createReferenceNotifier({admit: () => undefined}).notify(change, [link("nobody", "b-1"), archived]);
    expect(delivery).toEqual({delivered: [], gone: [], unavailable: [link("nobody", "b-1"), archived]});
    expect(other.receive).not.toHaveBeenCalled();
    expect(notifications.error).not.toHaveBeenCalled();
  } finally { release(); }
});

it("refuses a notice from a plugin instance that ended, a change without a target, and too many links", async () => {
  const notifier = createReferenceNotifier({admit: () => { throw new Error("plugin_activation_context_closed"); }});
  await expect(notifier.notify(change, [])).rejects.toThrow("plugin_activation_context_closed");
  const open = createReferenceNotifier({admit: () => undefined});
  await expect(open.notify({kind: "diagram", targetId: ""}, [])).rejects.toThrow("reference_change_invalid");
  await expect(open.notify({targetId: "d-1"} as unknown as ReferenceChange, [])).rejects.toThrow("reference_change_invalid");
  await expect(open.notify(change, undefined as unknown as readonly ReferenceLink[])).rejects.toThrow("reference_links_invalid");
  const many = Array.from({length: MAX_REFERENCE_LINKS + 1}, (_, index) => link(`n-${index}`, "b-1"));
  await expect(open.notify(change, many)).rejects.toThrow(`reference_links_limit: ${MAX_REFERENCE_LINKS + 1}`);
  expect(notifications.error).not.toHaveBeenCalled();
});

it("lets two owners hold one handler, and refuses another handler for the kind", () => {
  const handler = {confirm: vi.fn(async () => "alive" as const), receive: vi.fn(async () => undefined)};
  const first = registerReferenceHolder("note", handler);
  const second = registerReferenceHolder("note", handler);
  expect(() => registerReferenceHolder("note", {...handler})).toThrow("reference_holder_conflict: note");
  first(); first();
  // The second owner still holds it.
  expect(() => registerReferenceHolder("note", handler)).not.toThrow();
  const third = registerReferenceHolder("note", handler);
  second(); third();
});
