import { useCallback, useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type ThemePalette = "olive";

export const THEME_MODE_STORAGE_KEY = "ra:theme-mode";
export const DEFAULT_THEME_MODE: ThemeMode = "light";
export const DEFAULT_THEME_PALETTE: ThemePalette = "olive";

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export interface ThemeSnapshot {
  readonly mode: ThemeMode;
  readonly resolved: ResolvedTheme;
  readonly palette: ThemePalette;
}

export interface ThemeController {
  getMode(): ThemeMode;
  getResolved(): ResolvedTheme;
  getPalette(): ThemePalette;
  setMode(mode: ThemeMode): ResolvedTheme;
  subscribe(listener: (state: ThemeSnapshot) => void): () => void;
  dispose(): void;
}

export interface ThemeControllerOptions {
  readonly document?: Document | undefined;
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly matchMedia?: ((query: string) => MediaQueryList) | undefined;
  readonly palette?: ThemePalette | undefined;
}

export interface UseThemeModeResult {
  readonly mode: ThemeMode;
  readonly resolved: ResolvedTheme;
  readonly setMode: (mode: ThemeMode) => void;
}

const DEFAULT_SNAPSHOT: ThemeSnapshot = {
  mode: DEFAULT_THEME_MODE,
  resolved: "light",
  palette: DEFAULT_THEME_PALETTE,
};

interface InternalThemeController extends ThemeController {
  getSnapshot(): ThemeSnapshot;
}

let activeThemeController: InternalThemeController | undefined;
let fallbackThemeController: InternalThemeController | undefined;
let fallbackSubscriberCount = 0;
const activeControllerListeners = new Set<() => void>();

function notifyActiveControllerChange(): void {
  for (const listener of activeControllerListeners) listener();
}

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

export function resolveThemeMode(mode: ThemeMode, prefersDark: boolean): ResolvedTheme {
  if (mode === "system") return prefersDark ? "dark" : "light";
  return mode;
}

export function readStoredThemeMode(storage?: Pick<Storage, "getItem">): ThemeMode {
  try {
    const raw = storage?.getItem(THEME_MODE_STORAGE_KEY);
    return isThemeMode(raw) ? raw : DEFAULT_THEME_MODE;
  } catch {
    return DEFAULT_THEME_MODE;
  }
}

export function applyDocumentTheme(doc: Document, resolved: ResolvedTheme, palette: ThemePalette = DEFAULT_THEME_PALETTE): void {
  const root = doc.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.dataset.theme = palette;
  root.style.colorScheme = resolved;
}

function createThemeController(options: ThemeControllerOptions = {}, onDispose?: (controller: InternalThemeController) => void): InternalThemeController {
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  const storage = options.storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  const matchMediaFn = options.matchMedia ?? (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined);
  const palette = options.palette ?? DEFAULT_THEME_PALETTE;
  const media = matchMediaFn?.(DARK_MEDIA_QUERY);

  let mode: ThemeMode = readStoredThemeMode(storage);
  let resolved: ResolvedTheme = resolveThemeMode(mode, media?.matches ?? false);
  let snapshot: ThemeSnapshot = { mode, resolved, palette };
  const listeners = new Set<(state: ThemeSnapshot) => void>();

  const sync = (): ResolvedTheme => {
    resolved = resolveThemeMode(mode, media?.matches ?? false);
    if (doc) applyDocumentTheme(doc, resolved, palette);
    if (snapshot.mode !== mode || snapshot.resolved !== resolved || snapshot.palette !== palette) {
      snapshot = { mode, resolved, palette };
    }
    for (const listener of listeners) listener(snapshot);
    return resolved;
  };

  sync();

  const onMediaChange = (): void => {
    if (mode === "system") sync();
  };
  media?.addEventListener?.("change", onMediaChange);

  const controller: InternalThemeController = {
    getMode: () => mode,
    getResolved: () => resolved,
    getPalette: () => palette,
    getSnapshot: () => snapshot,
    setMode(nextMode: ThemeMode): ResolvedTheme {
      mode = nextMode;
      try {
        storage?.setItem(THEME_MODE_STORAGE_KEY, nextMode);
      } catch {
        // Ignore restricted storage environments; in-memory theme still updates.
      }
      return sync();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      media?.removeEventListener?.("change", onMediaChange);
      listeners.clear();
      onDispose?.(controller);
    },
  };

  return controller;
}

export function getActiveThemeController(): ThemeController | undefined {
  return activeThemeController;
}

export function installThemeController(options: ThemeControllerOptions = {}): ThemeController {
  if (fallbackThemeController) {
    const staleFallback = fallbackThemeController;
    fallbackThemeController = undefined;
    fallbackSubscriberCount = 0;
    staleFallback.dispose();
  }
  const controller = createThemeController(options, disposed => {
    if (activeThemeController === disposed) {
      activeThemeController = undefined;
      notifyActiveControllerChange();
    }
  });
  activeThemeController = controller;
  notifyActiveControllerChange();
  return controller;
}

function ensureThemeController(): InternalThemeController {
  if (activeThemeController) return activeThemeController;
  if (!fallbackThemeController) {
    fallbackThemeController = createThemeController();
  }
  return fallbackThemeController;
}

function subscribeThemeStore(onStoreChange: () => void): () => void {
  let currentUnsubscribe: (() => void) | undefined;
  let subscribedToFallback = false;

  const attach = (): void => {
    currentUnsubscribe?.();
    currentUnsubscribe = undefined;
    if (subscribedToFallback) {
      subscribedToFallback = false;
      fallbackSubscriberCount = Math.max(0, fallbackSubscriberCount - 1);
      if (fallbackSubscriberCount === 0 && fallbackThemeController) {
        const unused = fallbackThemeController;
        fallbackThemeController = undefined;
        unused.dispose();
      }
    }

    const controller = ensureThemeController();
    if (controller === fallbackThemeController) {
      subscribedToFallback = true;
      fallbackSubscriberCount += 1;
    }
    currentUnsubscribe = controller.subscribe(onStoreChange);
  };

  attach();

  const onActiveChange = (): void => {
    attach();
    onStoreChange();
  };
  activeControllerListeners.add(onActiveChange);

  return () => {
    activeControllerListeners.delete(onActiveChange);
    currentUnsubscribe?.();
    currentUnsubscribe = undefined;
    if (subscribedToFallback) {
      subscribedToFallback = false;
      fallbackSubscriberCount = Math.max(0, fallbackSubscriberCount - 1);
      if (fallbackSubscriberCount === 0 && fallbackThemeController) {
        const unused = fallbackThemeController;
        fallbackThemeController = undefined;
        unused.dispose();
      }
    }
  };
}

function getThemeStoreSnapshot(): ThemeSnapshot {
  return ensureThemeController().getSnapshot();
}

function getServerThemeSnapshot(): ThemeSnapshot {
  return DEFAULT_SNAPSHOT;
}

export function useThemeMode(): UseThemeModeResult {
  const snapshot = useSyncExternalStore(subscribeThemeStore, getThemeStoreSnapshot, getServerThemeSnapshot);
  const setMode = useCallback((nextMode: ThemeMode) => {
    ensureThemeController().setMode(nextMode);
  }, []);
  return {
    mode: snapshot.mode,
    resolved: snapshot.resolved,
    setMode,
  };
}
