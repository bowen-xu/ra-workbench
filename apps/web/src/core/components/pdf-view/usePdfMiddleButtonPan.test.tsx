// @vitest-environment happy-dom

import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePdfMiddleButtonPan } from "./usePdfMiddleButtonPan";

let root: Root | undefined;

afterEach(async () => {
  if (root !== undefined) {
    await act(async () => root?.unmount());
    root = undefined;
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function PanHarness({ enabled = true }: { readonly enabled?: boolean }): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  usePdfMiddleButtonPan(enabled, containerRef);
  return (
    <div className="pdf-view pdf-viewer-container" data-testid="pdf-container" ref={containerRef}>
      <div className="pdfViewer">
        <div className="page" data-page-number="1">
          <div className="textLayer"><span>sample text</span></div>
          <button data-pdf-text-selection="true" type="button">saved highlight</button>
          <button type="button">action button</button>
          <a href="#ref">link</a>
          <input aria-label="editable" type="text" />
        </div>
      </div>
    </div>
  );
}

async function mountHarness(enabled = true) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<PanHarness enabled={enabled} />));
  const container = host.querySelector<HTMLDivElement>("[data-testid='pdf-container']");
  if (container === null) throw new Error("missing pdf container");
  container.scrollLeft = 200;
  container.scrollTop = 300;
  let capturedId: number | undefined;
  const setPointerCapture = vi.fn((id: number) => { capturedId = id; });
  const hasPointerCapture = vi.fn((id: number) => capturedId === id);
  const releasePointerCapture = vi.fn((id: number) => { if (capturedId === id) capturedId = undefined; });
  container.setPointerCapture = setPointerCapture;
  container.hasPointerCapture = hasPointerCapture;
  container.releasePointerCapture = releasePointerCapture;
  return {
    container,
    setPointerCapture,
    hasPointerCapture,
    releasePointerCapture,
    textSpan: container.querySelector<HTMLElement>(".textLayer span")!,
    savedHighlight: container.querySelector<HTMLButtonElement>("[data-pdf-text-selection]")!,
    actionButton: container.querySelector<HTMLButtonElement>("button:not([data-pdf-text-selection])")!,
    link: container.querySelector<HTMLAnchorElement>("a")!,
    input: container.querySelector<HTMLInputElement>("input")!,
  };
}

describe("usePdfMiddleButtonPan", () => {
  it("prevents default autoscroll, pans scrollLeft/scrollTop on middle-button drag, and releases capture on pointerup", async () => {
    const h = await mountHarness(true);

    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1, buttons: 4 });
    h.textSpan.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);

    const pointerDown = new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 1, buttons: 4, clientX: 100, clientY: 120,
    });
    h.textSpan.dispatchEvent(pointerDown);
    expect(pointerDown.defaultPrevented).toBe(true);
    expect(h.container.dataset.panning).toBe("true");
    expect(h.setPointerCapture).toHaveBeenCalledWith(7);

    const move = new PointerEvent("pointermove", {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 1, buttons: 4, clientX: 135, clientY: 70,
    });
    window.dispatchEvent(move);
    expect(move.defaultPrevented).toBe(true);
    expect(h.container.scrollLeft).toBe(165);
    expect(h.container.scrollTop).toBe(350);

    const up = new PointerEvent("pointerup", {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 1, buttons: 0, clientX: 135, clientY: 70,
    });
    window.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    expect(h.container.dataset.panning).toBeUndefined();
    expect(h.releasePointerCapture).toHaveBeenCalledWith(7);

    const auxClick = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    h.textSpan.dispatchEvent(auxClick);
    expect(auxClick.defaultPrevented).toBe(true);

    // Subsequent moves after release do not scroll the container.
    window.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 1, buttons: 0, clientX: 200, clientY: 200,
    }));
    expect(h.container.scrollLeft).toBe(165);
    expect(h.container.scrollTop).toBe(350);
  });

  it("cleans up panning state and pointer capture on pointercancel or window blur", async () => {
    const h = await mountHarness(true);

    h.savedHighlight.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 3, pointerType: "mouse", button: 1, buttons: 4, clientX: 50, clientY: 50,
    }));
    expect(h.container.dataset.panning).toBe("true");
    expect(h.setPointerCapture).toHaveBeenCalledWith(3);

    window.dispatchEvent(new PointerEvent("pointercancel", {
      bubbles: true, cancelable: true, pointerId: 3, pointerType: "mouse", button: 1,
    }));
    expect(h.container.dataset.panning).toBeUndefined();
    expect(h.releasePointerCapture).toHaveBeenCalledWith(3);

    // Also cleans up when window loses focus mid-pan.
    h.textSpan.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 4, pointerType: "mouse", button: 1, buttons: 4, clientX: 50, clientY: 50,
    }));
    expect(h.container.dataset.panning).toBe("true");
    window.dispatchEvent(new Event("blur"));
    expect(h.container.dataset.panning).toBeUndefined();
    expect(h.releasePointerCapture).toHaveBeenCalledWith(4);
  });

  it("ignores non-middle buttons, interactive controls, inputs, and disabled state", async () => {
    const h = await mountHarness(true);

    // Left button and right button do not start panning.
    for (const button of [0, 2]) {
      const event = new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", button, clientX: 100, clientY: 100,
      });
      h.textSpan.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(h.container.dataset.panning).toBeUndefined();
    }

    // Middle-clicking interactive controls or editable inputs does not hijack them.
    for (const target of [h.actionButton, h.link, h.input]) {
      const event = new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, pointerId: 2, pointerType: "mouse", button: 1, buttons: 4, clientX: 100, clientY: 100,
      });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(h.container.dataset.panning).toBeUndefined();
    }
    expect(h.setPointerCapture).not.toHaveBeenCalled();

    // Disabled state ignores middle button too.
    await act(async () => root?.render(<PanHarness enabled={false} />));
    const disabledEvent = new PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: "mouse", button: 1, buttons: 4, clientX: 100, clientY: 100,
    });
    h.textSpan.dispatchEvent(disabledEvent);
    expect(disabledEvent.defaultPrevented).toBe(false);
    expect(h.container.dataset.panning).toBeUndefined();
  });
});
