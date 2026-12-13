// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PALETTE,
  installThemeController,
  readStoredThemeMode,
  resolveThemeMode,
  THEME_MODE_STORAGE_KEY,
} from "./themeController";

function createMemoryStorage(initial: Record<string, string> = {}): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function createFakeMatchMedia(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  const mql = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
  } as unknown as MediaQueryList;
  return {
    matchMedia: () => mql,
    setMatches(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

describe("themeController", () => {
  it("defaults to light mode when storage is empty or invalid", () => {
    expect(readStoredThemeMode(createMemoryStorage())).toBe(DEFAULT_THEME_MODE);
    expect(readStoredThemeMode(createMemoryStorage({ [THEME_MODE_STORAGE_KEY]: "bogus" }))).toBe("light");
    expect(resolveThemeMode("system", true)).toBe("dark");
    expect(resolveThemeMode("system", false)).toBe("light");
  });

  it("applies olive palette and dark class to documentElement and persists mode changes", () => {
    const storage = createMemoryStorage();
    const fakeMedia = createFakeMatchMedia(true);
    const controller = installThemeController({ document, storage, matchMedia: fakeMedia.matchMedia });
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);

    expect(controller.getMode()).toBe("light");
    expect(controller.getResolved()).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.theme).toBe(DEFAULT_THEME_PALETTE);
    expect(document.documentElement.style.colorScheme).toBe("light");

    controller.setMode("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(storage.getItem(THEME_MODE_STORAGE_KEY)).toBe("dark");
    expect(listener).toHaveBeenLastCalledWith({ mode: "dark", resolved: "dark", palette: "olive" });

    controller.setMode("system");
    expect(controller.getResolved()).toBe("dark");
    fakeMedia.setMatches(false);
    expect(controller.getResolved()).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    unsubscribe();
    controller.dispose();
  });
});
