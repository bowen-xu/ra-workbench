// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  isElementEffectivelyVisible,
  useVisibleLayoutMeasurement,
  visibleLayoutRect,
} from "./useVisibleLayoutMeasurement";

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
const resizes: {
  run: (entries?: readonly ResizeObserverEntry[]) => void;
  disconnect: ReturnType<typeof vi.fn>;
}[] = [];
let width = 1_200;
let height = 600;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; host?.remove(); resizes.length = 0;
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

function makeResizeEntry(target: Element, nextWidth: number, nextHeight: number): ResizeObserverEntry {
  return {
    target,
    contentRect: new DOMRectReadOnly(0, 0, nextWidth, nextHeight),
    borderBoxSize: [{ inlineSize: nextWidth, blockSize: nextHeight }],
    contentBoxSize: [{ inlineSize: nextWidth, blockSize: nextHeight }],
    devicePixelContentBoxSize: [{ inlineSize: nextWidth, blockSize: nextHeight }],
  } as ResizeObserverEntry;
}

function setup(options?: { readonly nonZeroWhenHidden?: boolean }) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    disconnect = vi.fn();
    constructor(run: (entries?: readonly ResizeObserverEntry[]) => void) {
      resizes.push({ run, disconnect: this.disconnect });
    }
    observe() {}
  });
  width = 1_200;
  height = 600;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!options?.nonZeroWhenHidden && this.closest("[hidden]")) return new DOMRect();
    return new DOMRect(0, 0, width, height);
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    if (!options?.nonZeroWhenHidden && this.closest("[hidden]")) return 0;
    return width;
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
}

it("keeps the latest callback, rebinds changed DOM owners and disconnects on unmount", async () => {
  setup();
  const measured = vi.fn();
  function Harness({ owner, label }: { readonly owner: string; readonly label: string }) {
    const target = useRef<HTMLDivElement>(null);
    useVisibleLayoutMeasurement(() => target.current, (_element, bounds) => measured(label, bounds.width));
    return <div key={owner} ref={target} />;
  }
  await act(async () => root!.render(<Harness owner="one" label="old" />));
  await act(async () => root!.render(<Harness owner="one" label="new" />));
  expect(resizes).toHaveLength(1);
  measured.mockClear();
  await act(async () => resizes[0]!.run());
  expect(measured).toHaveBeenLastCalledWith("new", 1_200);
  await act(async () => root!.render(<Harness owner="two" label="new" />));
  expect(resizes[0]!.disconnect).toHaveBeenCalledTimes(1);
  expect(resizes).toHaveLength(2);
  await act(async () => root!.unmount()); root = undefined;
  expect(resizes[1]!.disconnect).toHaveBeenCalledTimes(1);
});

it("remeasures committed reveals even without ResizeObserver and does not loop on equal sizes", async () => {
  setup(); vi.stubGlobal("ResizeObserver", undefined);
  const commits = vi.fn();
  function Harness({ hidden }: { readonly hidden: boolean }) {
    const target = useRef<HTMLDivElement>(null), [size, setSize] = useState(0);
    useVisibleLayoutMeasurement(() => target.current, (_element, bounds) => { commits(); setSize(bounds.width); });
    return <div hidden={hidden} ref={target}>{size}</div>;
  }
  await act(async () => root!.render(<Harness hidden={false} />));
  expect(host.textContent).toBe("1200");
  await act(async () => root!.render(<Harness hidden />));
  width = 800;
  await act(async () => root!.render(<Harness hidden={false} />));
  expect(host.textContent).toBe("800");
  expect(commits.mock.calls.length).toBeLessThan(10);
});

it("avoids repeated synchronous getBoundingClientRect calls on unrelated rerenders when ResizeObserver is active and owner is unchanged", async () => {
  setup();
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const measured = vi.fn();
  function Harness({ tick }: { readonly tick: number }) {
    const target = useRef<HTMLDivElement>(null);
    useVisibleLayoutMeasurement(() => target.current, (_element, bounds) => measured(tick, bounds.width));
    return <div ref={target} data-tick={tick} />;
  }

  await act(async () => root!.render(<Harness tick={1} />));
  expect(resizes).toHaveLength(1);
  rectSpy.mockClear();
  measured.mockClear();

  // Unrelated parent rerenders while the element stays visible and keeps the same DOM owner.
  await act(async () => root!.render(<Harness tick={2} />));
  await act(async () => root!.render(<Harness tick={3} />));
  await act(async () => root!.render(<Harness tick={4} />));

  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();
  expect(resizes).toHaveLength(1);
});

it("skips getBoundingClientRect while disabled, reuses observer across re-enable, and skips equal-size RO notifications", async () => {
  setup();
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const measured = vi.fn();
  let node: HTMLDivElement | null = null;
  function Harness({ enabled, tick }: { readonly enabled: boolean; readonly tick: number }) {
    const target = useRef<HTMLDivElement>(null);
    useVisibleLayoutMeasurement(() => target.current, (element, bounds) => {
      node = element;
      measured(tick, bounds.width);
    }, { enabled });
    return <div ref={target} data-tick={tick} />;
  }

  // Initial mount with enabled=false performs 0 measurements and installs 0 ResizeObservers.
  await act(async () => root!.render(<Harness enabled={false} tick={1} />));
  await act(async () => root!.render(<Harness enabled={false} tick={2} />));
  await act(async () => { window.dispatchEvent(new Event("resize")); });
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();
  expect(resizes).toHaveLength(0);

  // First enable measures once and attaches a single ResizeObserver.
  width = 960;
  await act(async () => root!.render(<Harness enabled tick={3} />));
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(measured).toHaveBeenCalledExactlyOnceWith(3, 960);
  expect(resizes).toHaveLength(1);

  // Disabling keeps the observer attached to the same retained node (no churn)
  // while suppressing measurements.
  rectSpy.mockClear();
  measured.mockClear();
  await act(async () => root!.render(<Harness enabled={false} tick={4} />));
  await act(async () => root!.render(<Harness enabled={false} tick={5} />));
  expect(resizes[0]!.disconnect).not.toHaveBeenCalled();
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();

  // Re-enabling the same retained node (with no resize while disabled) reuses
  // the existing ResizeObserver with 0 synchronous getBoundingClientRect() calls.
  await act(async () => root!.render(<Harness enabled tick={6} />));
  expect(resizes).toHaveLength(1);
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();

  // An equal-size ResizeObserver delivery skips both getBoundingClientRect and measure.
  await act(async () => resizes[0]!.run([makeResizeEntry(node!, 960, 600)]));
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();

  // Only a real dimension change measures and notifies.
  width = 720;
  await act(async () => resizes[0]!.run([makeResizeEntry(node!, 720, 600)]));
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(measured).toHaveBeenCalledExactlyOnceWith(6, 720);

  // If window.resize occurs while disabled, 0 measurements happen while disabled,
  // and re-enabling performs the deferred measurement without waiting for RO.
  rectSpy.mockClear();
  measured.mockClear();
  await act(async () => root!.render(<Harness enabled={false} tick={7} />));
  width = 640;
  await act(async () => { window.dispatchEvent(new Event("resize")); });
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();

  await act(async () => root!.render(<Harness enabled tick={8} />));
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(measured).toHaveBeenCalledExactlyOnceWith(8, 640);
});

it("performs 0 getBoundingClientRect calls when target resolves to null and disconnects stale observer", async () => {
  setup();
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const measured = vi.fn();
  function Harness({ attached, tick }: { readonly attached: boolean; readonly tick: number }) {
    const target = useRef<HTMLDivElement>(null);
    useVisibleLayoutMeasurement(() => (attached ? target.current : null), (_element, bounds) => measured(tick, bounds.width));
    return attached ? <div ref={target} /> : null;
  }

  await act(async () => root!.render(<Harness attached={false} tick={1} />));
  await act(async () => root!.render(<Harness attached={false} tick={2} />));
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();
  expect(resizes).toHaveLength(0);

  await act(async () => root!.render(<Harness attached tick={3} />));
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(measured).toHaveBeenCalledExactlyOnceWith(3, 1_200);
  expect(resizes).toHaveLength(1);

  rectSpy.mockClear();
  measured.mockClear();
  await act(async () => root!.render(<Harness attached={false} tick={4} />));
  await act(async () => root!.render(<Harness attached={false} tick={5} />));
  expect(resizes[0]!.disconnect).toHaveBeenCalledTimes(1);
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();
});

it("short-circuits before getBoundingClientRect inside hidden/inert content-visibility containers even when getBoundingClientRect would return non-zero", async () => {
  setup({ nonZeroWhenHidden: true });
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");

  // Direct helper checks
  expect(isElementEffectivelyVisible(null)).toBe(false);
  const detached = document.createElement("div");
  expect(isElementEffectivelyVisible(detached)).toBe(false);
  expect(visibleLayoutRect(detached)).toBeUndefined();

  const hiddenAncestor = document.createElement("div");
  hiddenAncestor.hidden = true;
  const hiddenChild = document.createElement("div");
  hiddenAncestor.append(hiddenChild);
  host.append(hiddenAncestor);
  expect(isElementEffectivelyVisible(hiddenChild)).toBe(false);
  expect(visibleLayoutRect(hiddenChild)).toBeUndefined();

  const inertAncestor = document.createElement("div");
  inertAncestor.setAttribute("inert", "");
  const inertChild = document.createElement("div");
  inertAncestor.append(inertChild);
  host.append(inertAncestor);
  expect(isElementEffectivelyVisible(inertChild)).toBe(false);
  expect(visibleLayoutRect(inertChild)).toBeUndefined();

  // Zero getBoundingClientRect calls were made while checking hidden/inert elements.
  expect(rectSpy).not.toHaveBeenCalled();
  hiddenAncestor.remove();
  inertAncestor.remove();

  // 2-arg hook callers automatically short-circuit on hidden mount, window resize, and fonts.ready.
  let resolveFonts!: () => void;
  const fontsReady = new Promise<void>((resolve) => { resolveFonts = resolve; });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: fontsReady },
  });

  const measured = vi.fn();
  function TwoArgHarness({ hidden, inert }: { readonly hidden: boolean; readonly inert: boolean }) {
    const target = useRef<HTMLDivElement>(null);
    useVisibleLayoutMeasurement(() => target.current, (_element, bounds) => measured(bounds.width));
    return (
      <div hidden={hidden} inert={inert}>
        <div ref={target} />
      </div>
    );
  }

  await act(async () => root!.render(<TwoArgHarness hidden inert />));
  await act(async () => { window.dispatchEvent(new Event("resize")); });
  await act(async () => { resolveFonts(); await fontsReady; });

  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();

  // Revealing the surface performs the deferred initial measurement cleanly.
  width = 880;
  await act(async () => root!.render(<TwoArgHarness hidden={false} inert={false} />));
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(measured).toHaveBeenCalledExactlyOnceWith(880);

  // If a 2-arg caller receives an RO callback while hidden (e.g. ancestor hidden
  // toggles before reveal), it still performs 0 rect calls while hidden and
  // corrects changed bounds on reveal even without a post-reveal RO delivery.
  rectSpy.mockClear();
  measured.mockClear();
  await act(async () => root!.render(<TwoArgHarness hidden inert />));
  await act(async () => resizes.forEach((observer) => observer.run()));
  expect(rectSpy).not.toHaveBeenCalled();
  expect(measured).not.toHaveBeenCalled();

  width = 640;
  await act(async () => root!.render(<TwoArgHarness hidden={false} inert={false} />));
  expect(rectSpy).toHaveBeenCalledTimes(1);
  expect(measured).toHaveBeenCalledExactlyOnceWith(640);
});
