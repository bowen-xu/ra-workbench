import { useEffect, useState, useSyncExternalStore } from "react";
import type { NoteEmbedDisplay, NoteEmbedKind, NoteEmbedMenuEntry, NoteEmbedProvider } from "@research-assistant/workbench-sdk/domain-capabilities";
import { NOTE_EMBED_KIND_PATTERN } from "@research-assistant/core/notes";
import { getOptionalCapabilityProviders } from "../../public/domainCapabilities";
import { getCapabilityServiceRevision, subscribeCapabilityServices } from "../../runtime/plugins/capabilityServices";

const EMBEDS = "note.embeds";
const EMBEDS_VERSION = 1;

/** One kind of embed content with the provider that serves it. */
export interface NoteEmbedSource {
  readonly kind: string;
  readonly title: string;
  readonly menu: NoteEmbedMenuEntry | undefined;
  readonly provider: NoteEmbedProvider;
  readonly pluginId: string;
}

/** The live providers in activation order. The first provider to name a kind
 * owns it; a later claim of the same kind is left out. A provider whose kinds
 * cannot be read is skipped, so one package cannot hide the others. */
export async function loadNoteEmbedSources(): Promise<readonly NoteEmbedSource[]> {
  const sources = new Map<string, NoteEmbedSource>();
  for (const { pluginId, service } of getOptionalCapabilityProviders<NoteEmbedProvider>(EMBEDS, EMBEDS_VERSION)) {
    let kinds: readonly NoteEmbedKind[];
    try {
      kinds = await service.kinds();
    } catch (reason: unknown) {
      console.warn(`note_embed_kinds_unavailable: ${pluginId}`, reason);
      continue;
    }
    for (const kind of kinds) {
      if (sources.has(kind.kind) || !NOTE_EMBED_KIND_PATTERN.test(kind.kind) || !kind.title.trim()) continue;
      sources.set(kind.kind, { kind: kind.kind, title: kind.title, menu: kind.menu, provider: service, pluginId });
    }
  }
  return [...sources.values()];
}

const isSize = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** Reads the display a provider chose for one target. One that is not well
 * formed, or of a form this editor does not draw, reads as absent: a card. */
export function noteEmbedDisplayOf(value: unknown): NoteEmbedDisplay | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { form, image, width, height, thumbnail, resizable } = value as Record<string, unknown>;
  if (form === "preview") {
    // Resizing is not every provider's: only the one that says so gets it.
    return image instanceof Blob && isSize(width) && isSize(height)
      ? { form: "preview", image, width, height, ...(resizable === true ? { resizable: true } : {}) } : undefined;
  }
  return form === "card" ? { form: "card", ...(thumbnail instanceof Blob ? { thumbnail } : {}) } : undefined;
}

/** The kinds offered right now, undefined until the providers were read once.
 * It follows providers that appear or withdraw. */
export function useNoteEmbedSources(): readonly NoteEmbedSource[] | undefined {
  const revision = useSyncExternalStore(subscribeCapabilityServices, getCapabilityServiceRevision, getCapabilityServiceRevision);
  const [sources, setSources] = useState<readonly NoteEmbedSource[] | undefined>(undefined);
  useEffect(() => {
    let active = true;
    void loadNoteEmbedSources().then((value) => { if (active) setSources(value); });
    return () => { active = false; };
  }, [revision]);
  return sources;
}
