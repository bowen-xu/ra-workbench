// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLazyVisibleActivation } from "./useLazyVisibleActivation";

class MockIntersectionObserver implements IntersectionObserver {
  static instances: MockIntersectionObserver[] = [];

  readonly root: Element | Document | null = null;
  readonly rootMargin: string;
  readonly thresholds: ReadonlyArray<number> = [0];
  readonly observed = new Set<Element>();
  readonly unobserveCalls: Element[] = [];
  readonly callback: IntersectionObserverCallback;

  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.callback = callback;
    this.rootMargin = options?.rootMargin ?? "0px";
    MockIntersectionObserver.instances.push(this);
  }

  observe = (target: Element): void => {
    this.observed.add(target);
  };

  unobserve = (target: Element): void => {
    this.observed.delete(target);
    this.unobserveCalls.push(target);
  };

  disconnect = (): void => {
    this.observed.clear();
  };

  takeRecords = (): IntersectionObserverEntry[] => [];

  trigger(targets: readonly Element[], isIntersecting = true): void {
    const entries = targets.map((target) => ({
      target,
      isIntersecting,
      intersectionRatio: isIntersecting ? 1 : 0,
      boundingClientRect: target.getBoundingClientRect(),
      intersectionRect: target.getBoundingClientRect(),
      rootBounds: null,
      time: performance.now(),
    }) as IntersectionObserverEntry);
    this.callback(entries, this);
  }
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  MockIntersectionObserver.instances = [];
  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("useLazyVisibleActivation", () => {
  it("stays inactive while offscreen, activates once on intersection, and shares one observer", async () => {
    function Item({ id }: { readonly id: string }) {
      const { ref, active, activate } = useLazyVisibleActivation<HTMLDivElement>();
      return (
        <div
          ref={ref}
          data-id={id}
          data-active={String(active)}
          onPointerEnter={activate}
        />
      );
    }

    await act(async () => {
      root.render(
        <>
          <Item id="a" />
          <Item id="b" />
          <Item id="c" />
        </>,
      );
    });

    expect(MockIntersectionObserver.instances).toHaveLength(1);
    const io = MockIntersectionObserver.instances[0]!;
    expect(io.rootMargin).toBe("120px");
    expect(io.observed.size).toBe(3);

    const elA = container.querySelector('[data-id="a"]')!;
    const elB = container.querySelector('[data-id="b"]')!;
    const elC = container.querySelector('[data-id="c"]')!;
    expect(elA.getAttribute("data-active")).toBe("false");
    expect(elB.getAttribute("data-active")).toBe("false");
    expect(elC.getAttribute("data-active")).toBe("false");

    // Non-intersecting update keeps all inactive.
    await act(async () => {
      io.trigger([elA], false);
    });
    expect(elA.getAttribute("data-active")).toBe("false");

    // Intersecting activates only elA and unobserves it immediately.
    await act(async () => {
      io.trigger([elA], true);
    });
    expect(elA.getAttribute("data-active")).toBe("true");
    expect(elB.getAttribute("data-active")).toBe("false");
    expect(io.observed.has(elA)).toBe(false);
    expect(io.unobserveCalls).toContain(elA);

    // Manual activate() via pointerover/pointerenter activates elB and unobserves it.
    await act(async () => {
      elB.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(elB.getAttribute("data-active")).toBe("true");
    expect(io.observed.has(elB)).toBe(false);

    // Unmounting unobserves remaining element elC.
    await act(async () => root.unmount());
    expect(io.observed.size).toBe(0);
    expect(io.unobserveCalls).toContain(elC);
  });

  it("does not observe when enabled is false", async () => {
    function DisabledItem() {
      const { ref, active } = useLazyVisibleActivation<HTMLDivElement>({ enabled: false });
      return <div ref={ref} data-active={String(active)} />;
    }

    await act(async () => {
      root.render(<DisabledItem />);
    });
    expect(MockIntersectionObserver.instances).toHaveLength(0);
    expect(container.querySelector("div")?.getAttribute("data-active")).toBe("false");
  });
});
