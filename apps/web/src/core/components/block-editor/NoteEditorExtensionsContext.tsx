import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  NoteEditorExtensionPack,
  NoteEditorExtensionProvider,
  NoteExtensionEditorHandle,
  NoteExtensionNodeOccurrence,
  NoteExtensionUnavailableNotice,
  NoteTocSectionContribution,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { getAppRuntime } from "../../runtime/appRuntime";
import { getOptionalCapabilityProviders } from "../../public/domainCapabilities";
import {
  getCapabilityServiceRevision,
  isCapabilityActivating,
  peekCapabilityProviders,
  subscribeCapabilityServices,
} from "../../runtime/plugins/capabilityServices";
import { notify } from "../../services/notifications";
import type { NoteSlashItem } from "./noteEditingCommands";
import {
  buildExtensionSlashItems,
  collectExtensionOccurrences,
  createNoteExtensionEditorHandle,
  NOTE_EDITOR_EXTENSIONS_CAPABILITY,
  NOTE_EDITOR_EXTENSIONS_VERSION,
  sameExtensionOccurrences,
  type NoteExtensionEditorBridge,
} from "./noteEditorExtensions";

export interface NoteEditorExtensionsInjection {
  readonly extensionPacks?: readonly NoteEditorExtensionPack[] | undefined;
  readonly tocExtensions?: readonly NoteTocSectionContribution[] | undefined;
  readonly renderUnavailableExtension?: ((notice: NoteExtensionUnavailableNotice) => ReactNode) | undefined;
  readonly onCommandUnavailable?: ((notice: NoteExtensionUnavailableNotice) => void) | undefined;
}

export interface NoteEditorExtensionsContextValue {
  readonly documentId: string | undefined;
  readonly readOnly: boolean;
  readonly status: "loading" | "ready";
  readonly providerRevision: number;
  readonly packs: readonly NoteEditorExtensionPack[];
  readonly tocSections: readonly NoteTocSectionContribution[];
  readonly occurrences: readonly NoteExtensionNodeOccurrence[];
  readonly editorHandle: NoteExtensionEditorHandle | undefined;
  readonly renderUnavailable: (notice: NoteExtensionUnavailableNotice, fallback: () => ReactNode) => ReactNode;
  readonly notifyCommandUnavailable: (notice: NoteExtensionUnavailableNotice) => void;
  readonly getSlashItems: () => NoteSlashItem[];
}

const InjectionContext = createContext<NoteEditorExtensionsInjection | undefined>(undefined);
const RuntimeContext = createContext<NoteEditorExtensionsContextValue | undefined>(undefined);

export function defaultNotifyCommandUnavailable(notice: NoteExtensionUnavailableNotice): void {
  notify.warning(notice.message, { id: `note-extension-unavailable:${notice.extensionId}` });
}

function mergeInjections(
  outer: NoteEditorExtensionsInjection | undefined,
  inner: NoteEditorExtensionsInjection | undefined,
): NoteEditorExtensionsInjection {
  return {
    extensionPacks: [
      ...(outer?.extensionPacks ?? []),
      ...(inner?.extensionPacks ?? []),
    ],
    tocExtensions: [
      ...(outer?.tocExtensions ?? []),
      ...(inner?.tocExtensions ?? []),
    ],
    renderUnavailableExtension: inner?.renderUnavailableExtension ?? outer?.renderUnavailableExtension,
    onCommandUnavailable: inner?.onCommandUnavailable ?? outer?.onCommandUnavailable,
  };
}

/** Direct React injection channel for extension packs, TOC sections, and degraded
 * unavailable-notice handlers. Can wrap `NoteEditorSurface` or `BlockEditor` in
 * tests and non-plugin hosts without mocking the plugin loader. */
export function NoteEditorExtensionsProvider({
  extensionPacks,
  tocExtensions,
  renderUnavailableExtension,
  onCommandUnavailable,
  children,
}: NoteEditorExtensionsInjection & { readonly children: ReactNode }): React.JSX.Element {
  const outer = useContext(InjectionContext);
  const merged = useMemo(
    () => mergeInjections(outer, {
      extensionPacks,
      tocExtensions,
      renderUnavailableExtension,
      onCommandUnavailable,
    }),
    [outer, extensionPacks, tocExtensions, renderUnavailableExtension, onCommandUnavailable],
  );
  return <InjectionContext.Provider value={merged}>{children}</InjectionContext.Provider>;
}

export function useOptionalNoteEditorExtensions(): NoteEditorExtensionsContextValue | undefined {
  const runtime = useContext(RuntimeContext);
  const injection = useContext(InjectionContext);
  return useMemo(() => {
    if (runtime) return runtime;
    if (!injection) return undefined;
    const packs = injection.extensionPacks ?? [];
    const tocSections = [
      ...packs.flatMap(pack => pack.tocSections ?? []),
      ...(injection.tocExtensions ?? []),
    ];
    return {
      documentId: undefined,
      readOnly: false,
      status: "ready",
      providerRevision: 0,
      packs,
      tocSections,
      occurrences: [],
      editorHandle: undefined,
      renderUnavailable: (notice, fallback) => {
        if (injection.renderUnavailableExtension) {
          return injection.renderUnavailableExtension(notice);
        }
        for (const pack of packs) {
          if (pack.unavailableNotice) return pack.unavailableNotice(notice);
        }
        return fallback();
      },
      notifyCommandUnavailable: injection.onCommandUnavailable ?? defaultNotifyCommandUnavailable,
      getSlashItems: () => [],
    };
  }, [runtime, injection]);
}

export function useNoteEditorExtensions(): NoteEditorExtensionsContextValue {
  const value = useOptionalNoteEditorExtensions();
  if (value) return value;
  return {
    documentId: undefined,
    readOnly: false,
    status: "ready",
    providerRevision: 0,
    packs: [],
    tocSections: [],
    occurrences: [],
    editorHandle: undefined,
    renderUnavailable: (_notice, fallback) => fallback(),
    notifyCommandUnavailable: defaultNotifyCommandUnavailable,
    getSlashItems: () => [],
  };
}

export function NoteEditorExtensionsRuntimeProvider({
  editor,
  documentId,
  readOnly,
  extensionsEnabled,
  extensionPacks,
  tocExtensions,
  renderUnavailableExtension,
  onCommandUnavailable,
  children,
}: NoteEditorExtensionsInjection & {
  readonly editor: NoteExtensionEditorBridge;
  readonly documentId?: string | undefined;
  readonly readOnly: boolean;
  readonly extensionsEnabled: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  const outer = useContext(InjectionContext);
  const merged = useMemo(
    () => mergeInjections(outer, {
      extensionPacks,
      tocExtensions,
      renderUnavailableExtension,
      onCommandUnavailable,
    }),
    [outer, extensionPacks, tocExtensions, renderUnavailableExtension, onCommandUnavailable],
  );

  const capabilityRevision = useSyncExternalStore(
    subscribeCapabilityServices,
    getCapabilityServiceRevision,
    getCapabilityServiceRevision,
  );
  const [providerTick, setProviderTick] = useState(0);
  const [packTick, setPackTick] = useState(0);

  const liveProvidersCount = extensionsEnabled
    ? (getAppRuntime().hostPorts?.[NOTE_EDITOR_EXTENSIONS_CAPABILITY]
      ? 1
      : peekCapabilityProviders<NoteEditorExtensionProvider>(
        NOTE_EDITOR_EXTENSIONS_CAPABILITY,
        NOTE_EDITOR_EXTENSIONS_VERSION,
      ).length)
    : 0;
  const activating = extensionsEnabled && isCapabilityActivating(NOTE_EDITOR_EXTENSIONS_CAPABILITY);
  const loadKey = `${extensionsEnabled ? 1 : 0}:${capabilityRevision}`;
  const [loadedState, setLoadedState] = useState<{
    readonly key: string;
    readonly packs: readonly NoteEditorExtensionPack[];
  }>(() => ({ key: liveProvidersCount === 0 ? loadKey : "", packs: [] }));

  useEffect(() => {
    if (!extensionsEnabled) {
      setLoadedState({ key: loadKey, packs: [] });
      return;
    }
    let active = true;
    const unsubscribes: (() => void)[] = [];
    const registerCleanup = (fn: () => void) => {
      if (active) unsubscribes.push(fn);
      else fn();
    };

    const providers = getOptionalCapabilityProviders<NoteEditorExtensionProvider>(
      NOTE_EDITOR_EXTENSIONS_CAPABILITY,
      NOTE_EDITOR_EXTENSIONS_VERSION,
    );

    for (const { pluginId, service } of providers) {
      if (typeof service.subscribe === "function") {
        void Promise.resolve(service.subscribe(() => {
          if (active) setProviderTick(t => t + 1);
        })).then(
          (unsub) => { if (typeof unsub === "function") registerCleanup(unsub); },
          (reason: unknown) => { console.warn(`note_editor_extensions_subscribe_failed: ${pluginId}`, reason); },
        );
      }
    }

    if (providers.length === 0) {
      setLoadedState({ key: loadKey, packs: [] });
      return () => {
        active = false;
        for (const unsub of unsubscribes) unsub();
      };
    }

    void Promise.all(providers.map(async ({ pluginId, service }) => {
      try {
        return await service.loadExtensionPack();
      } catch (reason: unknown) {
        console.warn(`note_editor_extensions_load_failed: ${pluginId}`, reason);
        return undefined;
      }
    })).then((results) => {
      if (!active) return;
      setLoadedState({
        key: loadKey,
        packs: results.filter((pack): pack is NoteEditorExtensionPack => pack !== undefined),
      });
    });

    return () => {
      active = false;
      for (const unsub of unsubscribes) unsub();
    };
  }, [extensionsEnabled, loadKey]);

  const allPacks = useMemo(() => {
    const capabilityPacks = extensionsEnabled && liveProvidersCount > 0 ? loadedState.packs : [];
    const directPacks = merged.extensionPacks ?? [];
    return [...capabilityPacks, ...directPacks];
  }, [extensionsEnabled, liveProvidersCount, loadedState.packs, merged.extensionPacks]);

  // Subscribe to pack-level synchronous stores (e.g. plugin configuration / catalog changes).
  useEffect(() => {
    const cleanups: (() => void)[] = [];
    for (const pack of allPacks) {
      if (typeof pack.subscribe === "function") {
        try {
          cleanups.push(pack.subscribe(() => setPackTick(t => t + 1)));
        } catch (reason: unknown) {
          console.warn(`note_editor_extensions_pack_subscribe_failed: ${pack.packId}`, reason);
        }
      }
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [allPacks]);

  // Synchronous occurrence projection via editor.onChange + useSyncExternalStore.
  const occurrenceStore = useMemo(() => {
    let current = collectExtensionOccurrences(editor.document);
    const listeners = new Set<() => void>();
    let stopEditor: (() => void) | undefined;
    const refresh = () => {
      const next = collectExtensionOccurrences(editor.document);
      if (!sameExtensionOccurrences(current, next)) {
        current = next;
        for (const listener of [...listeners]) listener();
      }
    };
    return {
      getSnapshot: () => current,
      subscribe: (listener: () => void) => {
        if (listeners.size === 0) {
          stopEditor = editor.onChange(refresh);
        }
        listeners.add(listener);
        refresh();
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) {
            stopEditor?.();
            stopEditor = undefined;
          }
        };
      },
    };
  }, [editor]);

  const occurrences = useSyncExternalStore(
    occurrenceStore.subscribe,
    occurrenceStore.getSnapshot,
    occurrenceStore.getSnapshot,
  );

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const documentIdRef = useRef(documentId);
  documentIdRef.current = documentId;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const packsRef = useRef(allPacks);
  packsRef.current = allPacks;
  const onCommandUnavailableRef = useRef(merged.onCommandUnavailable);
  onCommandUnavailableRef.current = merged.onCommandUnavailable;

  const editorHandle = useMemo(() => createNoteExtensionEditorHandle({
    editor,
    getDocumentId: () => documentIdRef.current,
    isReadOnly: () => readOnlyRef.current,
    isMounted: () => mountedRef.current,
  }), [editor]);

  const notifyCommandUnavailable = useCallback((notice: NoteExtensionUnavailableNotice) => {
    const handler = onCommandUnavailableRef.current ?? defaultNotifyCommandUnavailable;
    handler(notice);
  }, []);

  const renderUnavailable = useCallback((notice: NoteExtensionUnavailableNotice, fallback: () => ReactNode): ReactNode => {
    if (merged.renderUnavailableExtension) {
      return merged.renderUnavailableExtension(notice);
    }
    for (const pack of allPacks) {
      if (pack.unavailableNotice) return pack.unavailableNotice(notice);
    }
    return fallback();
  }, [merged.renderUnavailableExtension, allPacks]);

  const getSlashItems = useCallback(() => buildExtensionSlashItems({
    packs: packsRef.current,
    editor,
    getDocumentId: () => documentIdRef.current,
    isReadOnly: () => readOnlyRef.current,
    isMounted: () => mountedRef.current,
    onCommandUnavailable: notifyCommandUnavailable,
  }), [editor, notifyCommandUnavailable]);

  const tocSections = useMemo(() => [
    ...allPacks.flatMap(pack => pack.tocSections ?? []),
    ...(merged.tocExtensions ?? []),
  ], [allPacks, merged.tocExtensions]);

  const isLoading = extensionsEnabled && (activating || (liveProvidersCount > 0 && loadedState.key !== loadKey));
  const providerRevision = capabilityRevision * 10_000 + providerTick * 100 + packTick;

  const value = useMemo<NoteEditorExtensionsContextValue>(() => ({
    documentId,
    readOnly,
    status: isLoading ? "loading" : "ready",
    providerRevision,
    packs: allPacks,
    tocSections,
    occurrences,
    editorHandle,
    renderUnavailable,
    notifyCommandUnavailable,
    getSlashItems,
  }), [
    documentId,
    readOnly,
    isLoading,
    providerRevision,
    allPacks,
    tocSections,
    occurrences,
    editorHandle,
    renderUnavailable,
    notifyCommandUnavailable,
    getSlashItems,
  ]);

  return (
    <InjectionContext.Provider value={merged}>
      <RuntimeContext.Provider value={value}>{children}</RuntimeContext.Provider>
    </InjectionContext.Provider>
  );
}
