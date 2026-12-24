// @vitest-environment happy-dom
import { act, useMemo, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useVirtualListWindow, type VirtualListWindowResult } from "./useVirtualListWindow";

interface SampleItem {
  readonly id: string;
  readonly label: string;
  readonly tall?: boolean;
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createItems(count: number): readonly SampleItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `item-${index}`,
    label: `Row ${index}`,
    tall: index % 10 === 0,
  }));
}

function installRafQueue() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.set(++nextId, cb);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    frames.delete(id);
  });
  return async () => {
    await act(async () => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((cb) => cb(16));
    });
  };
}

it("windows variable-height rows, supports variant keys, pinnedIds, focus/aria-expanded retention, and vertical span queries", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const flush = installRafQueue();
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "scroller" ? 300 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "scroller" ? 500 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.rowId) {
      const idx = Number(this.dataset.rowId.replace("item-", ""));
      return new DOMRect(0, 0, 500, idx % 10 === 0 ? 60 : 30);
    }
    if (this.classList.contains("sticky-header")) return new DOMRect(0, 0, 500, 30);
    return new DOMRect(0, 0, 500, 300);
  });

  const items = createItems(150);
  let latest!: VirtualListWindowResult<SampleItem>;

  function Harness({ pinned, expandedId }: { readonly pinned?: readonly string[]; readonly expandedId?: string }) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const windowed = useVirtualListWindow({
      items,
      scrollRef,
      getItemId: (item) => item.id,
      estimateHeight: (item) => (item.tall ? 60 : 30),
      getVariantKey: (item) => (item.id === expandedId ? "expanded" : item.tall ? "tall" : "normal"),
      variantToken: expandedId,
      rowSelector: "[data-row-id]",
      getRowElementId: (el) => el.dataset.rowId,
      stickyHeaderSelector: ".sticky-header",
      pinnedIds: pinned,
    });
    latest = windowed;
    return (
      <div id="scroller" ref={scrollRef}>
        <div className="sticky-header" />
        <div ref={windowed.bodyRef}>
          {windowed.rows.map(({ item, gap }) => (
            <div key={item.id}>
              {gap > 0 && <div style={{ height: gap }} />}
              <div data-row-id={item.id}>
                <button type="button" aria-expanded={item.id === expandedId ? "true" : "false"}>
                  {item.label}
                </button>
              </div>
            </div>
          ))}
          <div style={{ height: windowed.bottomHeight }} />
        </div>
      </div>
    );
  }

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  await act(async () => root!.render(<Harness pinned={["item-140"]} />));
  await flush();

  // Windowed rows are bounded, and externally pinned item-140 stays rendered.
  expect(host.querySelectorAll("[data-row-id]").length).toBeLessThan(35);
  expect(host.querySelector('[data-row-id="item-140"]')).not.toBeNull();

  // Focus item-0, scroll far away, verify item-0 stays mounted until focus leaves.
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[data-row-id="item-0"] button')!.focus();
  });
  const scroller = host.querySelector<HTMLDivElement>("#scroller")!;
  scroller.scrollTop = 2_000;
  await act(async () => scroller.dispatchEvent(new Event("scroll")));
  await flush();
  expect(host.querySelector('[data-row-id="item-0"]')).not.toBeNull();
  expect(host.querySelector('[data-row-id="item-60"]')).not.toBeNull();

  // Moving focus out releases the offscreen focused row.
  await act(async () => {
    const button = host!.querySelector<HTMLButtonElement>('[data-row-id="item-0"] button')!;
    button.blur();
    scroller.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
  });
  await flush();
  expect(host.querySelector('[data-row-id="item-0"]')).toBeNull();

  // getRangeForVerticalSpan matches variable-height offsets accurately:
  // item-0 is 60px [0..60], item-1 is 30px [60..90], item-2 is 30px [90..120]
  expect(latest.getRangeForVerticalSpan(10, 85)).toEqual({ first: 0, end: 2 });
  expect(latest.getRangeForVerticalSpan(60, 120)).toEqual({ first: 1, end: 3 });

  // measureRow updates item height dynamically when measurement changes.
  const rowEl = host.querySelector<HTMLElement>('[data-row-id="item-60"]')!;
  vi.spyOn(rowEl, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 120));
  const totalBefore = latest.totalHeight;
  await act(async () => latest.measureRow("item-60", rowEl));
  expect(latest.totalHeight).toBe(totalBefore + 60);
});

it("avoids synchronous geometry reads during hot resume and short-circuits inside hidden/inert content-visibility containers", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const resizes: { run: (entries: readonly ResizeObserverEntry[]) => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
  vi.stubGlobal("ResizeObserver", class {
    disconnect = vi.fn();
    constructor(run: (entries: readonly ResizeObserverEntry[]) => void) {
      resizes.push({ run, disconnect: this.disconnect });
    }
    observe() {}
  });

  // Simulate Chromium content-visibility: hidden returning non-zero clientHeight/getBoundingClientRect if queried!
  const clientHeightSpy = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "scroller" ? 400 : 0;
  });
  const clientWidthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.id === "scroller" ? 600 : 0;
  });
  const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 40));

  const items = createItems(80);
  let latest!: VirtualListWindowResult<SampleItem>;
  function Harness({ active, hidden }: { readonly active: boolean; readonly hidden: boolean }) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const windowed = useVirtualListWindow({
      items,
      scrollRef,
      getItemId: (item) => item.id,
      estimateHeight: 40,
      rowSelector: "[data-row-id]",
      getRowElementId: (el) => el.dataset.rowId,
      enabled: active,
    });
    latest = windowed;
    return (
      <div hidden={hidden} inert={hidden}>
        <div id="scroller" ref={scrollRef}>
          <div ref={windowed.bodyRef}>
            {windowed.rows.map(({ item, gap }) => (
              <div key={item.id}>
                {gap > 0 && <div style={{ height: gap }} />}
                <div data-row-id={item.id}>{item.label}</div>
              </div>
            ))}
            <div style={{ height: windowed.bottomHeight }} />
          </div>
        </div>
      </div>
    );
  }

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);

  // Initial mount while hidden+inert (even with enabled=true) must make 0 geometry reads.
  await act(async () => root!.render(<Harness active hidden />));
  expect(clientHeightSpy).not.toHaveBeenCalled();
  expect(clientWidthSpy).not.toHaveBeenCalled();
  expect(rectSpy).not.toHaveBeenCalled();

  // Reveal once so initial measurements are captured.
  await act(async () => root!.render(<Harness active hidden={false} />));
  expect(clientHeightSpy).toHaveBeenCalled();

  // Deactivate and hot-resume with unchanged items: 0 synchronous geometry reads!
  await act(async () => root!.render(<Harness active={false} hidden />));
  clientHeightSpy.mockClear();
  clientWidthSpy.mockClear();
  rectSpy.mockClear();

  await act(async () => root!.render(<Harness active hidden={false} />));
  expect(clientHeightSpy).not.toHaveBeenCalled();
  expect(clientWidthSpy).not.toHaveBeenCalled();
  expect(rectSpy).not.toHaveBeenCalled();

  // Equal-size ResizeObserver delivery on hot-resume also skips all geometry reads.
  const scroller = host.querySelector<HTMLElement>("#scroller")!;
  await act(async () => {
    resizes.at(-1)!.run([{
      target: scroller,
      contentRect: new DOMRectReadOnly(0, 0, 600, 400),
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
    } as ResizeObserverEntry]);
  });
  expect(clientHeightSpy).not.toHaveBeenCalled();
  expect(rectSpy).not.toHaveBeenCalled();

  // scrollToItem while hidden defers until revealed; visible scrollToItem scrolls cleanly.
  await act(async () => root!.render(<Harness active={false} hidden />));
  await act(async () => latest.scrollToItem("item-50", { align: "start" }));
  expect(scroller.scrollTop).toBe(0);

  await act(async () => root!.render(<Harness active hidden={false} />));
  expect(scroller.scrollTop).toBe(2_000);
});

it("supports headless clientHeight === 0 fallback in scrollToItem", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(0);

  const items = createItems(120);
  let latest!: VirtualListWindowResult<SampleItem>;
  function Harness() {
    const scrollRef = useRef<HTMLDivElement>(null);
    const windowed = useVirtualListWindow({
      items,
      scrollRef,
      getItemId: (item) => item.id,
      estimateHeight: 35,
      initialCount: 20,
    });
    latest = windowed;
    return (
      <div id="scroller" ref={scrollRef}>
        <div ref={windowed.bodyRef}>
          {windowed.rows.map(({ item }) => <div key={item.id} data-row-id={item.id}>{item.label}</div>)}
        </div>
      </div>
    );
  }

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  expect(host.querySelector('[data-row-id="item-90"]')).toBeNull();

  await act(async () => latest.scrollToItem("item-90", { align: "center" }));
  expect(host.querySelector('[data-row-id="item-90"]')).not.toBeNull();
});
