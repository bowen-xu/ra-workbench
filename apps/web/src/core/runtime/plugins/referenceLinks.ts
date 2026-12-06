import type {ReferenceChange, ReferenceDelivery, ReferenceLink, ReferenceNotifier} from "@research-assistant/workbench-sdk/domain-capabilities";
import {notify} from "../../services/notifications";

export type ReferenceState = "alive" | "gone" | "unavailable";

/** The handler of one kind of holder, the content that carries references to
 * other owners' content. It answers the handshake and takes the notice. */
export interface ReferenceHolder {
  /** Whether the link still stands in what the holder saved. `gone` once the
   * holder no longer carries it: the object is deleted or in the trash, or the
   * place that held it was removed or points elsewhere. `unavailable` is a read
   * that failed just now; the link stands until the next notice asks again. */
  confirm(link: ReferenceLink, change: ReferenceChange): Promise<ReferenceState>;
  /** The link stands and the content it refers to was stored. */
  receive(link: ReferenceLink, change: ReferenceChange): Promise<void>;
  /** What a report calls one object of the holder, such as a note by its
   * title. Nothing when the holder has no name to give, and a report then
   * names the object by its kind and id. */
  describe?(holderId: string): Promise<string | undefined>;
}

/** A notice names its holders this many times at most; a plugin that hands
 * over more has a record it should rebuild. */
export const MAX_REFERENCE_LINKS = 2000;
/** How many holders one report names; the rest are counted. */
export const NAMED_REFERENCE_HOLDERS = 5;

/** Each holder kind with its handler and how many registrations stand on it. */
const holders = new Map<string, {readonly holder: ReferenceHolder; readonly users: number}>();

/** Registers the handler of a holder kind for as long as the caller keeps the
 * result. Core's own objects are the holders; a kind has one handler, which
 * several owners may hold at once, and never two. */
export function registerReferenceHolder(kind: string, holder: ReferenceHolder): () => void {
  const current = holders.get(kind);
  if (current && current.holder !== holder) throw new Error(`reference_holder_conflict: ${kind}`);
  holders.set(kind, {holder, users: (current?.users ?? 0) + 1});
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const latest = holders.get(kind);
    if (latest?.holder !== holder) return;
    if (latest.users > 1) holders.set(kind, {holder, users: latest.users - 1});
    else holders.delete(kind);
  };
}

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

/** A link a plugin hands over is read strictly; one that is not well formed is
 * left out of the notice. */
export function referenceLinkOf(value: unknown): ReferenceLink | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const {holder, holderId, placementId, targetId} = value as Record<string, unknown>;
  return text(holder) && text(holderId) && text(placementId) && text(targetId)
    ? {holder, holderId, placementId, targetId} : undefined;
}

/** The change a plugin tells of; one without a kind and a target is refused. */
export function referenceChangeOf(value: unknown): ReferenceChange {
  if (value === null || typeof value !== "object") throw new Error("reference_change_invalid");
  const {kind, targetId, label} = value as Record<string, unknown>;
  if (!text(kind) || !text(targetId)) throw new Error("reference_change_invalid");
  return {kind, targetId, ...(typeof label === "string" && label !== "" ? {label} : {})};
}

const failureMessage = (reason: unknown): string => reason instanceof Error ? reason.message : String(reason);

/** One report for a handshake that dropped links, naming every holder: as the
 * holder said at the same place in `names`, else by its kind and id. */
export function droppedReferenceMessage(change: ReferenceChange, gone: readonly ReferenceLink[], names: readonly (string | undefined)[]): string {
  const content = change.label ?? `${change.kind} ${change.targetId}`;
  const labels = [...new Set(gone.map((link, index) => names[index] ?? `${link.holder} ${link.holderId}`))];
  const named = labels.slice(0, NAMED_REFERENCE_HOLDERS);
  const rest = labels.length - named.length;
  return `reference_links_dropped：${content} 的 ${gone.length} 条引用已不存在，已从要通知的对象中移除：${named.join("、")}${rest > 0 ? ` 等 ${labels.length} 处` : ""}`;
}

/** Asks each holder what to call the objects whose links were dropped. Only
 * as many as a report can name are asked, each once; an answer that fails or
 * does not come is no name. */
async function namesOfDropped(gone: readonly ReferenceLink[]): Promise<(string | undefined)[]> {
  const asked = new Map<string, Promise<string | undefined>>();
  return Promise.all(gone.map(link => {
    const key = JSON.stringify([link.holder, link.holderId]);
    let answer = asked.get(key);
    if (!answer) {
      if (asked.size >= NAMED_REFERENCE_HOLDERS) return Promise.resolve(undefined);
      const describe = holders.get(link.holder)?.holder.describe;
      answer = describe ? describe(link.holderId).catch(() => undefined) : Promise.resolve(undefined);
      asked.set(key, answer);
    }
    return answer;
  }));
}

/** The reference notifier of one plugin instance (`core.references` v1). Every
 * notice begins with the handshake: Core asks each holder whether its link
 * still stands, delivers only to those that do, and names the rest for the
 * plugin to drop. A holder that fails to take a notice keeps its link all the
 * same. Nothing is awaited by a save. */
export function createReferenceNotifier({admit}: {readonly admit: () => void}): ReferenceNotifier {
  return Object.freeze({async notify(change: ReferenceChange, links: readonly ReferenceLink[]): Promise<ReferenceDelivery> {
    admit();
    const told = referenceChangeOf(change);
    if (!Array.isArray(links)) throw new Error("reference_links_invalid");
    if (links.length > MAX_REFERENCE_LINKS) throw new Error(`reference_links_limit: ${links.length}`);
    const delivered: ReferenceLink[] = [], gone: ReferenceLink[] = [], unavailable: ReferenceLink[] = [];
    // Every holder is asked at once; each answers from what it saved, so the
    // answer is the same whoever is asked before it.
    const answers = await Promise.all(links.flatMap(value => {
      const link = referenceLinkOf(value);
      // A link to another target is no part of this notice.
      if (!link || link.targetId !== told.targetId) return [];
      const holder = holders.get(link.holder)?.holder;
      // A holder that is not there, or whose read failed, keeps its link.
      return [(async () => ({link, holder, state: holder ? await holder.confirm(link, told).catch(() => "unavailable" as const) : "unavailable" as const}))()];
    }));
    for (const {link, holder, state} of answers) {
      if (state === "gone") gone.push(link);
      else if (state === "unavailable") unavailable.push(link);
      else if (holder) {
        await holder.receive(link, told).catch((reason: unknown) => {
          notify.error(`reference_notice_failed：${link.holder} ${link.holderId} 未能处理 ${told.kind} ${told.targetId} 的更新通知：${failureMessage(reason)}`,
            {id: `reference-notice:${link.holder}:${link.holderId}:${told.targetId}`});
        });
        delivered.push(link);
      }
    }
    // One report per notice, however many links it dropped.
    if (gone.length > 0) notify.error(droppedReferenceMessage(told, gone, await namesOfDropped(gone)), {id: `reference-links-dropped:${told.kind}:${told.targetId}`});
    return {delivered, gone, unavailable};
  }});
}
