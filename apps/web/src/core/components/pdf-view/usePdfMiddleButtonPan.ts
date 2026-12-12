import { useEffect, type RefObject } from "react";

interface ActiveMiddleButtonPan {
  readonly pointerId: number;
  readonly originX: number;
  readonly originY: number;
  readonly startScrollLeft: number;
  readonly startScrollTop: number;
  readonly trackMiddleButtonMask: boolean;
}

const MIDDLE_MOUSE_BUTTON = 1;
const MIDDLE_MOUSE_BUTTON_MASK = 4;

function isBlockedPanTarget(target: EventTarget | null): boolean {
  return target instanceof Element
    && target.closest("input,textarea,select,[contenteditable=true],[role=textbox],a,button:not([data-pdf-text-selection])") !== null;
}

/** Enable middle-button drag panning on the PDF scroll container without interfering with text selection or controls. */
export function usePdfMiddleButtonPan(
  enabled: boolean,
  containerRef: RefObject<HTMLDivElement | null>,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || container === null) return;

    let active: ActiveMiddleButtonPan | undefined;
    let suppressNextAuxClick = false;

    const releaseCapture = (pointerId: number): void => {
      try {
        if (typeof container.hasPointerCapture === "function" && container.hasPointerCapture(pointerId)) {
          container.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore browsers or synthetic events that do not retain capture.
      }
    };

    const stopPanning = (): void => {
      if (active === undefined) return;
      const { pointerId } = active;
      active = undefined;
      delete container.dataset.panning;
      releaseCapture(pointerId);
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", handlePointerCancel, true);
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };

    const handlePointerMove = (event: PointerEvent): void => {
      if (active === undefined || event.pointerId !== active.pointerId) return;
      if (active.trackMiddleButtonMask && (event.buttons & MIDDLE_MOUSE_BUTTON_MASK) === 0) {
        stopPanning();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      container.scrollLeft = active.startScrollLeft - (event.clientX - active.originX);
      container.scrollTop = active.startScrollTop - (event.clientY - active.originY);
    };

    const handlePointerUp = (event: PointerEvent): void => {
      if (active === undefined || event.pointerId !== active.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      suppressNextAuxClick = true;
      stopPanning();
    };

    const handlePointerCancel = (event: PointerEvent): void => {
      if (active === undefined || event.pointerId !== active.pointerId) return;
      suppressNextAuxClick = false;
      stopPanning();
    };

    const handleWindowBlur = (): void => {
      suppressNextAuxClick = false;
      stopPanning();
    };

    const handleVisibilityChange = (): void => {
      if (document.hidden) {
        suppressNextAuxClick = false;
        stopPanning();
      }
    };

    const handlePointerDown = (event: PointerEvent): void => {
      if (event.button !== MIDDLE_MOUSE_BUTTON || event.pointerType === "touch") return;
      if (isBlockedPanTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      stopPanning();
      suppressNextAuxClick = true;
      active = {
        pointerId: event.pointerId,
        originX: event.clientX,
        originY: event.clientY,
        startScrollLeft: container.scrollLeft,
        startScrollTop: container.scrollTop,
        trackMiddleButtonMask: (event.buttons & MIDDLE_MOUSE_BUTTON_MASK) !== 0,
      };
      container.dataset.panning = "true";
      try {
        container.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic events or non-capturable targets still pan via window listeners.
      }
      window.addEventListener("pointermove", handlePointerMove, true);
      window.addEventListener("pointerup", handlePointerUp, true);
      window.addEventListener("pointercancel", handlePointerCancel, true);
      window.addEventListener("blur", handleWindowBlur);
      document.addEventListener("visibilitychange", handleVisibilityChange);
    };

    const handleMouseDown = (event: MouseEvent): void => {
      if (event.button !== MIDDLE_MOUSE_BUTTON || isBlockedPanTarget(event.target)) return;
      // Suppress browser native middle-click autoscroll indicator.
      event.preventDefault();
    };

    const handleAuxClick = (event: MouseEvent): void => {
      if (event.button !== MIDDLE_MOUSE_BUTTON) return;
      if (!suppressNextAuxClick && active === undefined) return;
      suppressNextAuxClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    container.addEventListener("pointerdown", handlePointerDown, true);
    container.addEventListener("mousedown", handleMouseDown, true);
    container.addEventListener("auxclick", handleAuxClick, true);

    return () => {
      stopPanning();
      suppressNextAuxClick = false;
      container.removeEventListener("pointerdown", handlePointerDown, true);
      container.removeEventListener("mousedown", handleMouseDown, true);
      container.removeEventListener("auxclick", handleAuxClick, true);
    };
  }, [containerRef, enabled]);
}
