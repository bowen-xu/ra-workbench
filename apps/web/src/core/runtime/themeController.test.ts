// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_THEME_MODE,
  DEFAULT_THEME_PALETTE,
  getActiveThemeController,
  installThemeController,
  readStoredThemeMode,
  resolveThemeMode,
  THEME_MODE_STORAGE_KEY,
  useThemeMode,
  type UseThemeModeResult,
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

  it("registers and clears the active controller singleton via getActiveThemeController", () => {
    expect(getActiveThemeController()).toBeUndefined();
    const controller = installThemeController({ document, storage: createMemoryStorage(), matchMedia: createFakeMatchMedia(false).matchMedia });
    expect(getActiveThemeController()).toBe(controller);
    controller.dispose();
    expect(getActiveThemeController()).toBeUndefined();
  });

  it("exposes reactive state and setMode through useThemeMode with an active controller", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const storage = createMemoryStorage();
    const fakeMedia = createFakeMatchMedia(true);
    const controller = installThemeController({ document, storage, matchMedia: fakeMedia.matchMedia });
    let latest: UseThemeModeResult | undefined;

    function Probe() {
      latest = useThemeMode();
      return createElement("span", null, `${latest.mode}:${latest.resolved}`);
    }

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(createElement(Probe)));
      expect(host.textContent).toBe("light:light");

      await act(async () => {
        latest?.setMode("dark");
      });
      expect(host.textContent).toBe("dark:dark");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(storage.getItem(THEME_MODE_STORAGE_KEY)).toBe("dark");

      await act(async () => {
        controller.setMode("system");
      });
      expect(host.textContent).toBe("system:dark");

      await act(async () => {
        fakeMedia.setMatches(false);
      });
      expect(host.textContent).toBe("system:light");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      controller.dispose();
    }
  });

  it("lazily reads storage and applies theme in useThemeMode when no controller is installed", async () => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    document.documentElement.classList.remove("dark");
    let latest: UseThemeModeResult | undefined;

    function Probe() {
      latest = useThemeMode();
      return createElement("span", null, `${latest.mode}:${latest.resolved}`);
    }

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      expect(getActiveThemeController()).toBeUndefined();
      await act(async () => root.render(createElement(Probe)));
      expect(host.textContent).toBe("light:light");

      await act(async () => {
        latest?.setMode("dark");
      });
      expect(host.textContent).toBe("dark:dark");
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      expect(localStorage.getItem(THEME_MODE_STORAGE_KEY)).toBe("dark");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      localStorage.clear();
      document.documentElement.classList.remove("dark");
    }
  });
});
