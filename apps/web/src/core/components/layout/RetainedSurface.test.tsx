// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { RetainedSurface, RetainedSurfaceStage } from "./RetainedSurface";
import { isElementEffectivelyVisible, visibleLayoutRect } from "./useVisibleLayoutMeasurement";

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let styleEl: HTMLStyleElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  styleEl?.remove();
  styleEl = undefined;
  vi.restoreAllMocks();
});

it("manages hidden, inert, data-retained-active, and CSS content-visibility hiding cleanly", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  styleEl = document.createElement("style");
  styleEl.textContent = readFileSync("apps/web/src/core/components/layout/RetainedSurface.css", "utf8");
  document.head.append(styleEl);

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  function Harness({ activeTab, blocked = false }: { readonly activeTab: "a" | "b"; readonly blocked?: boolean }) {
    return (
      <RetainedSurfaceStage as="main" className="custom-stage">
        <RetainedSurface active={activeTab === "a"} inert={blocked} className="pane-a" data-surface="a">
          <button type="button">A</button>
        </RetainedSurface>
        <RetainedSurface active={activeTab === "b"} className="pane-b" data-surface="b">
          <button type="button">B</button>
        </RetainedSurface>
      </RetainedSurfaceStage>
    );
  }

  await act(async () => root!.render(<Harness activeTab="a" />));
  const stage = host.querySelector<HTMLElement>("main.retained-surface-stage.custom-stage")!;
  const surfaceA = host.querySelector<HTMLDivElement>('[data-surface="a"]')!;
  const surfaceB = host.querySelector<HTMLDivElement>('[data-surface="b"]')!;
  const buttonB = surfaceB.querySelector<HTMLButtonElement>("button")!;

  expect(stage).not.toBeNull();
  expect(getComputedStyle(stage).isolation).toBe("isolate");
  expect(getComputedStyle(stage).position).toBe("relative");

  expect(surfaceA.hidden).toBe(false);
  expect(surfaceA.hasAttribute("inert")).toBe(false);
  expect(surfaceA.dataset.retainedActive).toBe("true");
  expect(getComputedStyle(surfaceA).visibility).not.toBe("hidden");

  expect(surfaceB.hidden).toBe(true);
  expect(surfaceB.hasAttribute("inert")).toBe(true);
  expect(surfaceB.dataset.retainedActive).toBe("false");
  expect(getComputedStyle(surfaceB).visibility).toBe("hidden");
  expect(getComputedStyle(surfaceB).contentVisibility).toBe("hidden");
  expect(getComputedStyle(surfaceB).pointerEvents).toBe("none");
  expect(getComputedStyle(surfaceB).zIndex).toBe("-1");
  expect(getComputedStyle(surfaceB).display).not.toBe("none");

  // Zero-reflow visibility guard immediately short-circuits descendants inside hidden RetainedSurface.
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  expect(isElementEffectivelyVisible(buttonB)).toBe(false);
  expect(visibleLayoutRect(buttonB)).toBeUndefined();
  expect(rectSpy).not.toHaveBeenCalled();

  // Explicit inert prop still keeps active surface inert when blocked.
  await act(async () => root!.render(<Harness activeTab="a" blocked />));
  expect(surfaceA.hidden).toBe(false);
  expect(surfaceA.hasAttribute("inert")).toBe(true);

  // Switching to B flips states without unmounting A.
  await act(async () => root!.render(<Harness activeTab="b" />));
  expect(surfaceA.hidden).toBe(true);
  expect(surfaceA.hasAttribute("inert")).toBe(true);
  expect(surfaceA.dataset.retainedActive).toBe("false");
  expect(surfaceB.hidden).toBe(false);
  expect(surfaceB.hasAttribute("inert")).toBe(false);
  expect(surfaceB.dataset.retainedActive).toBe("true");
});

it("preserves display: flex and position: absolute under core/styles.css and UA [hidden] { display: none }", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  styleEl = document.createElement("style");
  styleEl.textContent = [
    // Simulate Chromium UA default `[hidden] { display: none }` plus host styles.css
    // loaded AFTER RetainedSurface.css, and a single-class legacy override.
    "[hidden] { display: none; }",
    readFileSync("apps/web/src/core/components/layout/RetainedSurface.css", "utf8"),
    readFileSync("apps/web/src/core/styles.css", "utf8"),
    ".legacy-surface { position: relative; }",
    ".legacy-surface[hidden] { display: none; }",
  ].join("\n");
  document.head.append(styleEl);

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  await act(async () => root!.render(
    <RetainedSurfaceStage className="literature-workspace-stage">
      <RetainedSurface active={false} className="library-surface" data-test-surface="library">
        <div>Library</div>
      </RetainedSurface>
      <RetainedSurface active={false} className="reader-tab-surface" data-test-surface="reader">
        <div>Reader</div>
      </RetainedSurface>
      <RetainedSurface active={false} className="legacy-surface" data-test-surface="legacy">
        <div>Legacy</div>
      </RetainedSurface>
    </RetainedSurfaceStage>,
  ));

  for (const name of ["library", "reader", "legacy"]) {
    const el = host.querySelector<HTMLDivElement>(`[data-test-surface="${name}"]`)!;
    const computed = getComputedStyle(el);
    expect(el.hidden).toBe(true);
    expect(el.hasAttribute("inert")).toBe(true);
    expect(computed.display).toBe("flex");
    expect(computed.position).toBe("absolute");
    expect(computed.visibility).toBe("hidden");
    expect(computed.contentVisibility).toBe("hidden");
    expect(computed.pointerEvents).toBe("none");
    expect(computed.zIndex).toBe("-1");
  }
});
