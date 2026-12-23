import { Menu } from "./overlay/OverlayPopup";
import "./ActionMenu.css";
import { MenuButton, MenuItem, MenuProvider, useMenuContext, useMenuStore } from "@ariakit/react";
import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type MouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ControlHint } from "./ControlHint";
export { useMenuStore as useActionMenuStore } from "@ariakit/react";

/** Input-triggered actions keep the caret in the editor while Ariakit owns the popup. */
export function InputActionMenu({ store, label, className, children }: {
  readonly store: ReturnType<typeof useMenuStore>;
  readonly label: string;
  readonly className: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return <MenuProvider store={store}>
    <Menu className={className} aria-label={label} gutter={6} fixed portal modal={false}
      autoFocusOnShow={false} autoFocusOnHide={false} focusOnMove={false}>
      {children}
    </Menu>
  </MenuProvider>;
}

interface ActionMenuProps {
  readonly label: string;
  readonly menuLabel?: string;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly className: string;
  readonly triggerClassName?: string;
  readonly contentClassName?: string;
  readonly disabled?: boolean;
  readonly hint?: boolean;
  readonly showTitle?: boolean;
  readonly triggerRef?: Ref<HTMLButtonElement>;
  readonly triggerRender?: ReactElement;
  readonly portalElement?: ComponentProps<typeof Menu>["portalElement"];
  readonly open?: boolean;
  readonly setOpen?: (open: boolean) => void;
  readonly autoFocusOnHide?: NonNullable<ComponentProps<typeof Menu>["autoFocusOnHide"]>;
  readonly hideOnEscape?: NonNullable<ComponentProps<typeof Menu>["hideOnEscape"]>;
  readonly placement?: NonNullable<ComponentProps<typeof MenuProvider>>["placement"];
  readonly portal?: boolean;
  /** Stateful pickers and in-flight configuration work keep their owner alive. */
  readonly keepMounted?: boolean;
}

interface PendingOpenIntent {
  readonly autoFocusOnShow: boolean;
  readonly initialFocus: "container" | "first" | "last";
}

interface TriggerRenderElementProps {
  readonly ref?: Ref<HTMLButtonElement>;
  readonly type?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-haspopup"?: "menu" | "listbox" | "tree" | "grid" | "dialog" | boolean;
  readonly "aria-expanded"?: boolean;
  readonly "aria-controls"?: string;
  readonly onClick?: MouseEventHandler<HTMLElement>;
  readonly onKeyDown?: KeyboardEventHandler<HTMLElement>;
  readonly children?: ReactNode;
}

const DEFAULT_OPEN_INTENT: PendingOpenIntent = {
  autoFocusOnShow: false,
  initialFocus: "container",
};

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): (() => void) | void {
  if (typeof ref === "function") return ref(value);
  if (ref && typeof ref === "object") {
    (ref as { current: T | null }).current = value;
  }
}

function getElementRef<T>(element: ReactElement | undefined): Ref<T> | undefined {
  if (!element) return undefined;
  const propsRef = (element.props as { readonly ref?: Ref<T> }).ref;
  if (propsRef !== undefined) return propsRef;
  return (element as { readonly ref?: Ref<T> }).ref;
}

function isTriggerDisabled(element: HTMLElement, disabledProp: boolean): boolean {
  return (
    disabledProp ||
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true"
  );
}

function isPointerInsideMenu(
  event: Event,
  anchor: HTMLElement | null,
  content: HTMLElement | null,
): boolean {
  const path = typeof event.composedPath === "function" ? event.composedPath() : [];
  const targets: readonly EventTarget[] = path.length > 0 ? path : event.target ? [event.target] : [];
  for (const node of targets) {
    if (!(node instanceof Element)) continue;
    if (anchor && anchor.contains(node)) return true;
    if (content && content.contains(node)) return true;
    if (node.getAttribute("role") === "menu" || node.closest('[role="menu"]') !== null) return true;
  }
  return false;
}

function isFocusOwnedOutsideMenu(
  doc: Document,
  anchor: HTMLElement,
  content: HTMLElement | null,
): boolean {
  const active = doc.activeElement;
  if (!active || !active.isConnected) return false;
  if (active === doc.body || active === doc.documentElement) return false;
  if (active === anchor) return false;
  if (content && content.contains(active)) return false;
  return true;
}

function restoreMenuFocus(
  anchor: HTMLElement | null,
  content: HTMLElement | null,
  setting: NonNullable<ComponentProps<typeof Menu>["autoFocusOnHide"]>,
): void {
  if (setting === false) return;
  const doc = anchor?.ownerDocument ?? content?.ownerDocument;
  if (doc && anchor && isFocusOwnedOutsideMenu(doc, anchor, content)) return;
  const focusableAnchor =
    anchor && anchor.isConnected && !isTriggerDisabled(anchor, false) ? anchor : null;
  if (typeof setting === "function") {
    const result: unknown = setting(focusableAnchor);
    if (result instanceof HTMLElement) {
      if (result.isConnected) result.focus();
      return;
    }
    if (result === false) return;
  }
  focusableAnchor?.focus();
}

function EagerActionMenu(props: ActionMenuProps & { readonly hasParentMenu: boolean }): React.JSX.Element {
  const trigger = <MenuButton {...(props.triggerRender ? { render: props.triggerRender } : {})} className={props.triggerClassName ?? "action-menu-trigger"} ref={props.triggerRef}
    disabled={props.disabled ?? false} aria-label={props.label}
    {...(props.open === undefined ? {} : { "aria-expanded": props.open })}>{props.trigger}</MenuButton>;
  return <MenuProvider placement={props.placement ?? (props.hasParentMenu ? "right-start" : "bottom-start")} {...(props.open === undefined ? {} : { open: props.open })} {...(props.setOpen === undefined ? {} : { setOpen: props.setOpen })}>
    <div className={props.className}>
      {props.hint || props.showTitle !== false ? <ControlHint content={props.label}>{trigger}</ControlHint> : trigger}
      <Menu className={`action-menu ${props.contentClassName ?? ""}`} aria-label={props.menuLabel ?? props.label}
        unmountOnHide={!props.keepMounted} gutter={6} portal={props.portal ?? false} {...(props.portalElement === undefined ? {} : { portalElement: props.portalElement })} fixed modal={false} autoFocusOnHide={props.autoFocusOnHide ?? true}
        {...(props.hideOnEscape === undefined ? {} : { hideOnEscape: props.hideOnEscape })}>
        {props.children}
      </Menu>
    </div>
  </MenuProvider>;
}

interface LazyActionMenuPopupProps {
  readonly menuId: string;
  readonly isOpenRef: RefObject<boolean>;
  readonly anchorRef: RefObject<HTMLButtonElement | null>;
  readonly storeRef: RefObject<ReturnType<typeof useMenuStore> | null>;
  readonly openIntentRef: RefObject<PendingOpenIntent>;
  readonly label: string;
  readonly contentClassName?: string;
  readonly portal: boolean;
  readonly portalElement?: ComponentProps<typeof Menu>["portalElement"];
  readonly autoFocusOnHide: NonNullable<ComponentProps<typeof Menu>["autoFocusOnHide"]>;
  readonly hideOnEscape?: NonNullable<ComponentProps<typeof Menu>["hideOnEscape"]>;
  readonly placement: NonNullable<NonNullable<ComponentProps<typeof MenuProvider>>["placement"]>;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

function LazyActionMenuPopup({
  menuId,
  isOpenRef,
  anchorRef,
  storeRef,
  openIntentRef,
  label,
  contentClassName,
  portal,
  portalElement,
  autoFocusOnHide,
  hideOnEscape,
  placement,
  onClose,
  children,
}: LazyActionMenuPopupProps): React.JSX.Element {
  const [initialIntent] = useState<PendingOpenIntent>(() => openIntentRef.current);
  const dismissedOutsideRef = useRef(false);
  const contentElementRef = useRef<HTMLElement | null>(null);
  const autoFocusOnHideRef = useRef(autoFocusOnHide);
  autoFocusOnHideRef.current = autoFocusOnHide;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const setContentNode = useCallback((node: HTMLDivElement | null) => {
    if (node) contentElementRef.current = node;
  }, []);

  const store = useMenuStore({
    open: true,
    setOpen: (nextOpen) => {
      if (!nextOpen) onCloseRef.current();
    },
    placement,
  });

  useLayoutEffect(() => {
    storeRef.current = store;
    const anchor = anchorRef.current;
    if (anchor) {
      store.setAnchorElement(anchor);
      store.setDisclosureElement(anchor);
    }
    store.setAutoFocusOnShow(initialIntent.autoFocusOnShow);
    store.setInitialFocus(initialIntent.initialFocus);
    return () => {
      if (storeRef.current === store) storeRef.current = null;
    };
  }, [store, anchorRef, storeRef, initialIntent]);

  useLayoutEffect(() => {
    return () => {
      if (isOpenRef.current || dismissedOutsideRef.current) return;
      restoreMenuFocus(anchorRef.current, contentElementRef.current, autoFocusOnHideRef.current);
    };
  }, [anchorRef, isOpenRef]);

  useEffect(() => {
    const doc = anchorRef.current?.ownerDocument ?? store.getState().contentElement?.ownerDocument;
    if (!doc) return;
    let alive = true;
    const handlePointerDown = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.isConnected) return;
      if (isPointerInsideMenu(event, anchorRef.current, store.getState().contentElement)) return;
      dismissedOutsideRef.current = true;
      store.hide();
      queueMicrotask(() => {
        if (alive) dismissedOutsideRef.current = false;
      });
    };
    doc.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      alive = false;
      doc.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [anchorRef, store]);

  const handleInteractOutside = useCallback(() => {
    dismissedOutsideRef.current = true;
    queueMicrotask(() => {
      if (isOpenRef.current) dismissedOutsideRef.current = false;
    });
    return true;
  }, [isOpenRef]);

  return <MenuProvider store={store}>
    <Menu
      ref={setContentNode}
      id={menuId}
      className={`action-menu ${contentClassName ?? ""}`}
      aria-label={label}
      unmountOnHide
      gutter={6}
      portal={portal}
      {...(portalElement === undefined ? {} : { portalElement })}
      fixed
      modal={false}
      autoFocusOnHide={false}
      hideOnInteractOutside={handleInteractOutside}
      {...(hideOnEscape === undefined ? {} : { hideOnEscape })}
    >
      {children}
    </Menu>
  </MenuProvider>;
}

function LazyActionMenu(props: ActionMenuProps): React.JSX.Element {
  const isControlled = props.open !== undefined;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = isControlled ? Boolean(props.open) : uncontrolledOpen;
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const menuId = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const storeRef = useRef<ReturnType<typeof useMenuStore> | null>(null);
  const openIntentRef = useRef<PendingOpenIntent>(DEFAULT_OPEN_INTENT);
  const setOpenRef = useRef(props.setOpen);
  setOpenRef.current = props.setOpen;

  const placement = props.placement ?? "bottom-start";

  const updateOpen = useCallback((nextOpen: boolean) => {
    if (!isControlled) setUncontrolledOpen(nextOpen);
    setOpenRef.current?.(nextOpen);
  }, [isControlled]);

  const handleClose = useCallback(() => {
    updateOpen(false);
  }, [updateOpen]);

  useEffect(() => {
    if (!isOpen) openIntentRef.current = DEFAULT_OPEN_INTENT;
  }, [isOpen]);

  const handleTriggerClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (isTriggerDisabled(event.currentTarget, Boolean(props.disabled))) return;
    if (isOpenRef.current) {
      updateOpen(false);
      return;
    }
    const isKeyboardClick = !event.detail;
    openIntentRef.current = {
      autoFocusOnShow: true,
      initialFocus: isKeyboardClick ? "first" : "container",
    };
    updateOpen(true);
  }, [props.disabled, updateOpen]);

  const handleTriggerKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (isTriggerDisabled(event.currentTarget, Boolean(props.disabled))) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const basePlacement = placement.split("-")[0];
    let arrowInitialFocus: "first" | "last" | undefined;
    if (event.key === "ArrowDown") arrowInitialFocus = "first";
    else if (event.key === "ArrowUp") arrowInitialFocus = "last";
    else if (event.key === "ArrowRight" && basePlacement === "right") arrowInitialFocus = "first";
    else if (event.key === "ArrowLeft" && basePlacement === "left") arrowInitialFocus = "first";

    if (arrowInitialFocus !== undefined) {
      event.preventDefault();
      if (isOpenRef.current) {
        const store = storeRef.current;
        if (store) {
          const id = arrowInitialFocus === "last" ? store.last() : store.first();
          store.move(id);
        }
        return;
      }
      openIntentRef.current = { autoFocusOnShow: true, initialFocus: arrowInitialFocus };
      updateOpen(true);
      return;
    }

    if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (isOpenRef.current) {
        updateOpen(false);
      } else {
        openIntentRef.current = { autoFocusOnShow: true, initialFocus: "first" };
        updateOpen(true);
      }
    }
  }, [props.disabled, placement, updateOpen]);

  const renderRef = getElementRef<HTMLButtonElement>(props.triggerRender);
  const mergedTriggerRef = useCallback((node: HTMLButtonElement | null) => {
    buttonRef.current = node;
    const triggerCleanup = assignRef(props.triggerRef, node);
    const renderCleanup = assignRef(renderRef, node);
    if (typeof triggerCleanup === "function" || typeof renderCleanup === "function") {
      return () => {
        buttonRef.current = null;
        if (typeof triggerCleanup === "function") triggerCleanup();
        else assignRef(props.triggerRef, null);
        if (typeof renderCleanup === "function") renderCleanup();
        else assignRef(renderRef, null);
      };
    }
  }, [props.triggerRef, renderRef]);

  const triggerClassName = props.triggerClassName ?? "action-menu-trigger";
  let triggerElement: ReactElement;

  if (props.triggerRender) {
    const renderElement = props.triggerRender as ReactElement<TriggerRenderElementProps>;
    const renderProps = renderElement.props;
    const mergedClassName = renderProps.className
      ? `${triggerClassName} ${renderProps.className}`
      : triggerClassName;
    const mergedOnClick: MouseEventHandler<HTMLElement> = (event) => {
      renderProps.onClick?.(event);
      handleTriggerClick(event);
    };
    const mergedOnKeyDown: KeyboardEventHandler<HTMLElement> = (event) => {
      renderProps.onKeyDown?.(event);
      handleTriggerKeyDown(event);
    };
    const clonedProps: TriggerRenderElementProps = {
      ref: mergedTriggerRef,
      className: mergedClassName,
      disabled: renderProps.disabled !== undefined ? renderProps.disabled : (props.disabled ?? false),
      "aria-label": renderProps["aria-label"] !== undefined ? renderProps["aria-label"] : props.label,
      "aria-haspopup": renderProps["aria-haspopup"] !== undefined ? renderProps["aria-haspopup"] : "menu",
      "aria-expanded": renderProps["aria-expanded"] !== undefined ? renderProps["aria-expanded"] : isOpen,
      onClick: mergedOnClick,
      onKeyDown: mergedOnKeyDown,
      ...(renderElement.type === "button" && renderProps.type === undefined ? { type: "button" } : {}),
      ...(isOpen && renderProps["aria-controls"] === undefined ? { "aria-controls": menuId } : {}),
      ...(renderProps.children !== undefined ? {} : { children: props.trigger }),
    };
    triggerElement = cloneElement(renderElement, clonedProps);
  } else {
    triggerElement = (
      <button
        type="button"
        ref={mergedTriggerRef}
        className={triggerClassName}
        disabled={props.disabled ?? false}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        {...(isOpen ? { "aria-controls": menuId } : {})}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        {props.trigger}
      </button>
    );
  }

  return <div className={props.className}>
    {props.hint || props.showTitle !== false ? <ControlHint content={props.label}>{triggerElement}</ControlHint> : triggerElement}
    {isOpen && (
      <LazyActionMenuPopup
        menuId={menuId}
        isOpenRef={isOpenRef}
        anchorRef={buttonRef}
        storeRef={storeRef}
        openIntentRef={openIntentRef}
        label={props.menuLabel ?? props.label}
        {...(props.contentClassName === undefined ? {} : { contentClassName: props.contentClassName })}
        portal={props.portal ?? false}
        {...(props.portalElement === undefined ? {} : { portalElement: props.portalElement })}
        autoFocusOnHide={props.autoFocusOnHide ?? true}
        {...(props.hideOnEscape === undefined ? {} : { hideOnEscape: props.hideOnEscape })}
        placement={placement}
        onClose={handleClose}
      >
        {props.children}
      </LazyActionMenuPopup>
    )}
  </div>;
}

/** Ariakit owns pointer/keyboard dismissal, navigation, placement and focus. */
export function ActionMenu(props: ActionMenuProps): React.JSX.Element {
  const parentMenu = useMenuContext();
  if (parentMenu !== undefined || props.keepMounted) {
    return <EagerActionMenu {...props} hasParentMenu={parentMenu !== undefined} />;
  }
  return <LazyActionMenu {...props} />;
}

/** The same action may also appear outside a menu, e.g. on the project list. */
export function ActionMenuItem({ hideOnClick = true, ...props }: ComponentProps<"button"> & { readonly hideOnClick?: boolean }): React.JSX.Element {
  const store = useMenuContext();
  return store
    ? <MenuItem store={store} hideOnClick={hideOnClick} disabled={props.disabled ?? false} render={<button type="button" {...props} />} />
    : <button type="button" {...props} />;
}
