export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type ThemePalette = "olive";

export const THEME_MODE_STORAGE_KEY = "ra:theme-mode";
export const DEFAULT_THEME_MODE: ThemeMode = "light";
export const DEFAULT_THEME_PALETTE: ThemePalette = "olive";

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export interface ThemeController {
  getMode(): ThemeMode;
  getResolved(): ResolvedTheme;
  getPalette(): ThemePalette;
  setMode(mode: ThemeMode): ResolvedTheme;
  subscribe(listener: (state: { readonly mode: ThemeMode; readonly resolved: ResolvedTheme; readonly palette: ThemePalette }) => void): () => void;
  dispose(): void;
}

export interface ThemeControllerOptions {
  readonly document?: Document | undefined;
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly matchMedia?: ((query: string) => MediaQueryList) | undefined;
  readonly palette?: ThemePalette | undefined;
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

export function installThemeController(options: ThemeControllerOptions = {}): ThemeController {
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  const storage = options.storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  const matchMediaFn = options.matchMedia ?? (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : undefined);
  const palette = options.palette ?? DEFAULT_THEME_PALETTE;
  const media = matchMediaFn?.(DARK_MEDIA_QUERY);

  let mode: ThemeMode = readStoredThemeMode(storage);
  let resolved: ResolvedTheme = resolveThemeMode(mode, media?.matches ?? false);
  const listeners = new Set<(state: { readonly mode: ThemeMode; readonly resolved: ResolvedTheme; readonly palette: ThemePalette }) => void>();

  const sync = (): ResolvedTheme => {
    resolved = resolveThemeMode(mode, media?.matches ?? false);
    if (doc) applyDocumentTheme(doc, resolved, palette);
    const snapshot = { mode, resolved, palette } as const;
    for (const listener of listeners) listener(snapshot);
    return resolved;
  };

  sync();

  const onMediaChange = (): void => {
    if (mode === "system") sync();
  };
  media?.addEventListener?.("change", onMediaChange);

  return {
    getMode: () => mode,
    getResolved: () => resolved,
    getPalette: () => palette,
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
    },
  };
}
