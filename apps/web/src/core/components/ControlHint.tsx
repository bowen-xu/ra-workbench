import { Tooltip } from "./overlay/OverlayPopup";
import { TooltipProvider, useTooltipStore } from "@ariakit/react";
import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type FocusEventHandler,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type MouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";

import "./ControlHint.css";

const HOVER_OPEN_DELAY_MS = 300;

interface ModalityState {
  keyboard: boolean;
}

const documentModality = new WeakMap<Document, ModalityState>();
const activeHintByDocument = new WeakMap<Document, () => void>();

function ensureKeyboardModalityTracker(doc: Document): ModalityState {
  const existing = documentModality.get(doc);
  if (existing) return existing;

  // Match Ariakit's default focus-visible assumption: keyboard/programmatic focus
  // starts active until pointer input or Escape explicitly leaves keyboard modality.
  const state: ModalityState = { keyboard: true };
  const onKeyDown = (event: globalThis.KeyboardEvent) => {
    if (event.key === "Escape") {
      activeHintByDocument.get(doc)?.();
      state.keyboard = false;
      return;
    }
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.key === "Meta" ||
      event.key === "Control" ||
      event.key === "Alt" ||
      event.key === "Shift"
    ) {
      return;
    }
    state.keyboard = true;
  };
  const onPointerDown = () => {
    state.keyboard = false;
  };
  doc.addEventListener("keydown", onKeyDown, { capture: true, passive: true });
  doc.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
  doc.addEventListener("mousedown", onPointerDown, { capture: true, passive: true });
  documentModality.set(doc, state);
  return state;
}

function isKeyboardModality(doc: Document): boolean {
  return ensureKeyboardModalityTracker(doc).keyboard;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): (() => void) | void {
  if (typeof ref === "function") return ref(value);
  if (ref && typeof ref === "object") {
    (ref as { current: T | null }).current = value;
  }
}

interface AnchorElementProps {
  readonly ref?: Ref<HTMLElement>;
  readonly onMouseOver?: MouseEventHandler<HTMLElement>;
  readonly onMouseMove?: MouseEventHandler<HTMLElement>;
  readonly onMouseLeave?: MouseEventHandler<HTMLElement>;
  readonly onFocus?: FocusEventHandler<HTMLElement>;
  readonly onBlur?: FocusEventHandler<HTMLElement>;
  readonly onClick?: MouseEventHandler<HTMLElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
  readonly "aria-describedby"?: string;
}

interface ActiveHintState {
  readonly anchor: HTMLElement;
  readonly source: "hover" | "focus";
}

interface ControlHintPopupProps {
  readonly anchor: HTMLElement;
  readonly id: string;
  readonly content: ReactNode;
  readonly shortcut: ReactNode;
  readonly placement: "top" | "bottom" | "left" | "right";
  readonly tooltipClassName: string | undefined;
  readonly hideOnHoverOutside: boolean;
  readonly onClose: () => void;
}

function ControlHintPopup({
  anchor,
  id,
  content,
  shortcut,
  placement,
  tooltipClassName,
  hideOnHoverOutside,
  onClose,
}: ControlHintPopupProps): React.JSX.Element {
  const tooltip = useTooltipStore({
    defaultOpen: true,
    placement,
    timeout: 0,
    hideTimeout: 0,
    setOpen: nextOpen => {
      if (!nextOpen) onClose();
    },
  });

  useLayoutEffect(() => {
    tooltip.setAnchorElement(anchor);
    tooltip.setDisclosureElement(anchor);
  }, [tooltip, anchor]);

  return (
    <TooltipProvider store={tooltip}>
      <Tooltip
        id={id}
        unmountOnHide
        portal
        gutter={6}
        flip={placement === "right" ? "left bottom top" : placement === "left" ? "right bottom top" : true}
        overlap={false}
        disablePointerEventsOnApproach={false}
        hideOnHoverOutside={hideOnHoverOutside}
        className={`control-hint${tooltipClassName ? ` ${tooltipClassName}` : ""}`}
      >
        <span className="control-hint-content">{content}</span>
        {shortcut && <kbd>{shortcut}</kbd>}
      </Tooltip>
    </TooltipProvider>
  );
}

/** Renders into the existing control so hints do not change its layout or behavior. */
export function ControlHint({
  children,
  content,
  shortcut,
  wrap = false,
  preferSidePlacement = false,
  placement = preferSidePlacement ? "left" : "top",
  tooltipClassName,
}: {
  readonly children: ReactElement;
  readonly content: ReactNode;
  readonly shortcut?: ReactNode;
  readonly wrap?: boolean;
  readonly preferSidePlacement?: boolean;
  /** Default "top". Without room it moves to the opposite side first. */
  readonly placement?: "top" | "bottom" | "left" | "right";
  readonly tooltipClassName?: string;
}): React.JSX.Element {
  const hasContent = content !== undefined && content !== null && content !== "" && content !== false;
  const tooltipId = useId();
  const anchorRef = useRef<HTMLElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const activeHintRef = useRef<ActiveHintState | null>(null);
  const activeDocRef = useRef<Document | null>(null);
  const [activeHint, setActiveHint] = useState<ActiveHintState | null>(null);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearHoverTimer();
    const doc = activeDocRef.current;
    if (doc && activeHintByDocument.get(doc) === dismiss) {
      activeHintByDocument.delete(doc);
    }
    activeDocRef.current = null;
    if (activeHintRef.current !== null) {
      activeHintRef.current = null;
      setActiveHint(null);
    }
  }, [clearHoverTimer]);

  const activate = useCallback((anchor: HTMLElement, source: "hover" | "focus") => {
    if (!anchor.isConnected) return;
    const doc = anchor.ownerDocument;
    const previousDismiss = activeHintByDocument.get(doc);
    if (previousDismiss && previousDismiss !== dismiss) {
      previousDismiss();
    }
    activeHintByDocument.set(doc, dismiss);
    activeDocRef.current = doc;
    const next: ActiveHintState = { anchor, source };
    activeHintRef.current = next;
    setActiveHint(current => (current && current.anchor === anchor && current.source === source ? current : next));
  }, [dismiss]);

  const setAnchorNode = useCallback((node: HTMLElement | null) => {
    anchorRef.current = node;
    if (node) ensureKeyboardModalityTracker(node.ownerDocument);
  }, []);

  useEffect(() => {
    if (!hasContent) dismiss();
  }, [hasContent, dismiss]);

  useEffect(() => dismiss, [dismiss]);

  const child = children as ReactElement<AnchorElementProps>;
  const childRef = wrap ? undefined : child.props.ref;

  const mergedRef = useCallback((node: HTMLElement | null) => {
    setAnchorNode(node);
    const childCleanup = assignRef(childRef, node);
    if (typeof childCleanup === "function") {
      return () => {
        setAnchorNode(null);
        childCleanup();
      };
    }
  }, [childRef, setAnchorNode]);

  const scheduleHoverOpen = useCallback((target: HTMLElement) => {
    if (!hasContent) return;
    anchorRef.current = target;
    if (activeHintRef.current !== null || hoverTimerRef.current !== null) return;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      const anchor = anchorRef.current ?? target;
      if (anchor.isConnected) activate(anchor, "hover");
    }, HOVER_OPEN_DELAY_MS);
  }, [hasContent, activate]);

  const handleMouseOver = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!wrap) child.props.onMouseOver?.(event);
    if (event.defaultPrevented) return;
    scheduleHoverOpen(event.currentTarget);
  }, [wrap, child.props.onMouseOver, scheduleHoverOpen]);

  const handleMouseMove = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!wrap) child.props.onMouseMove?.(event);
    if (event.defaultPrevented) return;
    scheduleHoverOpen(event.currentTarget);
  }, [wrap, child.props.onMouseMove, scheduleHoverOpen]);

  const handleMouseLeave = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!wrap) child.props.onMouseLeave?.(event);
    clearHoverTimer();
    // Hover hints belong to the control; keyboard hints stay visible until blur or Escape.
    if (activeHintRef.current?.source !== "focus") dismiss();
  }, [wrap, child.props.onMouseLeave, clearHoverTimer, dismiss]);

  const handleFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    if (!wrap) child.props.onFocus?.(event);
    if (event.defaultPrevented || !hasContent) return;
    const target = event.currentTarget;
    anchorRef.current = target;
    if (isKeyboardModality(target.ownerDocument)) {
      clearHoverTimer();
      activate(target, "focus");
    }
  }, [wrap, child.props.onFocus, hasContent, clearHoverTimer, activate]);

  const handleBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    if (!wrap) child.props.onBlur?.(event);
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    dismiss();
  }, [wrap, child.props.onBlur, dismiss]);

  const handleClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!wrap) child.props.onClick?.(event);
    dismiss();
  }, [wrap, child.props.onClick, dismiss]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (!wrap) child.props.onKeyDown?.(event);
    if (event.key === "Escape") dismiss();
  }, [wrap, child.props.onKeyDown, dismiss]);

  const showPopup = hasContent && activeHint !== null;
  const existingDescribedBy = wrap ? undefined : child.props["aria-describedby"];
  const describedBy = showPopup
    ? existingDescribedBy
      ? `${existingDescribedBy} ${tooltipId}`
      : tooltipId
    : existingDescribedBy;

  const anchorElement = wrap ? (
    <span
      className="control-hint-anchor"
      ref={setAnchorNode}
      onMouseOver={handleMouseOver}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...(describedBy !== undefined ? { "aria-describedby": describedBy } : {})}
    >
      {children}
    </span>
  ) : (
    cloneElement(child, {
      ref: mergedRef,
      onMouseOver: handleMouseOver,
      onMouseMove: handleMouseMove,
      onMouseLeave: handleMouseLeave,
      onFocus: handleFocus,
      onBlur: handleBlur,
      onClick: handleClick,
      onKeyDown: handleKeyDown,
      ...(describedBy !== undefined ? { "aria-describedby": describedBy } : {}),
    })
  );

  return (
    <>
      {anchorElement}
      {showPopup && (
        <ControlHintPopup
          anchor={activeHint.anchor}
          id={tooltipId}
          content={content}
          shortcut={shortcut}
          placement={placement}
          tooltipClassName={tooltipClassName}
          hideOnHoverOutside={activeHint.source !== "focus"}
          onClose={dismiss}
        />
      )}
    </>
  );
}
