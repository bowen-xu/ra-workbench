import type { ComponentProps, ReactElement, ReactNode } from "react";
import { ActionMenu, ActionMenuItem } from "../../components/ActionMenu";
import { cn } from "../utils";

export interface UiDropdownMenuProps {
  readonly label: string;
  readonly menuLabel?: string;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly triggerClassName?: string;
  readonly contentClassName?: string;
  readonly disabled?: boolean;
  readonly hint?: boolean;
  readonly showTitle?: boolean;
  readonly triggerRender?: ReactElement;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly placement?: ComponentProps<typeof ActionMenu>["placement"];
  readonly portal?: boolean;
  readonly keepMounted?: boolean;
  readonly triggerRef?: ComponentProps<typeof ActionMenu>["triggerRef"];
  readonly autoFocusOnHide?: boolean;
}

/** Rhea + Olive dropdown menu wrapping ActionMenu with an explicit opaque popover surface. */
export function UiDropdownMenu({
  label,
  menuLabel,
  trigger,
  children,
  className,
  triggerClassName,
  contentClassName,
  disabled,
  hint,
  showTitle = false,
  triggerRender,
  open,
  onOpenChange,
  placement,
  portal = true,
  keepMounted,
  triggerRef,
  autoFocusOnHide,
}: UiDropdownMenuProps): React.JSX.Element {
  return (
    <ActionMenu
      label={label}
      trigger={trigger}
      className={cn("inline-flex", className)}
      showTitle={showTitle}
      portal={portal}
      contentClassName={cn(
        "min-w-[168px] rounded-2xl border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
        contentClassName,
      )}
      {...(menuLabel === undefined ? {} : { menuLabel })}
      {...(triggerClassName === undefined ? {} : { triggerClassName })}
      {...(disabled === undefined ? {} : { disabled })}
      {...(hint === undefined ? {} : { hint })}
      {...(triggerRender === undefined ? {} : { triggerRender })}
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { setOpen: onOpenChange })}
      {...(placement === undefined ? {} : { placement })}
      {...(keepMounted === undefined ? {} : { keepMounted })}
      {...(triggerRef === undefined ? {} : { triggerRef })}
      {...(autoFocusOnHide === undefined ? {} : { autoFocusOnHide })}
    >
      {children}
    </ActionMenu>
  );
}

export interface UiDropdownMenuItemProps extends Omit<ComponentProps<"button">, "children"> {
  readonly children: ReactNode;
  readonly icon?: ReactNode;
  readonly shortcut?: ReactNode;
  readonly destructive?: boolean;
  readonly hideOnClick?: boolean;
}

export function UiDropdownMenuItem({
  children,
  icon,
  shortcut,
  destructive = false,
  hideOnClick = true,
  className,
  ...props
}: UiDropdownMenuItemProps): React.JSX.Element {
  return (
    <ActionMenuItem
      hideOnClick={hideOnClick}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-xl border-0 bg-transparent px-2.5 py-1.5 text-left text-[length:var(--ui-font-label)] transition-colors outline-none disabled:pointer-events-none disabled:opacity-45",
        destructive
          ? "text-destructive hover:bg-destructive/10 hover:text-destructive data-[active-item]:bg-destructive/10 data-[active-item]:text-destructive"
          : "text-popover-foreground hover:bg-accent hover:text-accent-foreground data-[active-item]:bg-accent data-[active-item]:text-accent-foreground",
        className,
      )}
      {...props}
    >
      {icon !== undefined && (
        <span className="inline-flex size-4 shrink-0 items-center justify-center opacity-80" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut !== undefined && (
        <span className="ml-auto shrink-0 text-[length:var(--ui-font-caption)] text-muted-foreground">
          {shortcut}
        </span>
      )}
    </ActionMenuItem>
  );
}

export type UiDropdownMenuSeparatorProps = ComponentProps<"div">;

export function UiDropdownMenuSeparator({
  className,
  ...props
}: UiDropdownMenuSeparatorProps): React.JSX.Element {
  return (
    <div
      role="separator"
      data-slot="dropdown-menu-separator"
      className={cn("my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export type UiDropdownMenuLabelProps = ComponentProps<"div">;

export function UiDropdownMenuLabel({
  className,
  ...props
}: UiDropdownMenuLabelProps): React.JSX.Element {
  return (
    <div
      data-slot="dropdown-menu-label"
      className={cn(
        "px-2.5 py-1 text-[length:var(--ui-font-caption)] font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}
