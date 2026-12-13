import { PopoverDisclosure, PopoverProvider } from "@ariakit/react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Popover as OverlayPopover } from "../../components/overlay/OverlayPopup";
import { cn } from "../utils";

export interface UiPopoverProps {
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly placement?: NonNullable<ComponentProps<typeof PopoverProvider>>["placement"];
  readonly gutter?: number;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly triggerClassName?: string;
  readonly triggerRender?: ReactElement;
  readonly disabled?: boolean;
  readonly unmountOnHide?: boolean;
}

/** Rhea + Olive popover surface built strictly on the managed OverlayPopup boundary. */
export function UiPopover({
  trigger,
  children,
  open,
  defaultOpen,
  onOpenChange,
  placement = "bottom-start",
  gutter = 6,
  ariaLabel,
  className,
  triggerClassName,
  triggerRender,
  disabled = false,
  unmountOnHide = true,
}: UiPopoverProps): React.JSX.Element {
  return (
    <PopoverProvider
      placement={placement}
      {...(open === undefined ? {} : { open })}
      {...(defaultOpen === undefined ? {} : { defaultOpen })}
      {...(onOpenChange === undefined ? {} : { setOpen: onOpenChange })}
    >
      <PopoverDisclosure
        disabled={disabled}
        {...(triggerRender === undefined ? {} : { render: triggerRender })}
        className={cn(
          triggerRender === undefined
            ? "inline-flex cursor-pointer items-center justify-center rounded-4xl border border-border bg-background px-2.5 py-1.5 text-[length:var(--ui-font-label)] text-foreground transition-colors outline-none hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
            : undefined,
          triggerClassName,
        )}
      >
        {trigger}
      </PopoverDisclosure>
      <OverlayPopover
        gutter={gutter}
        unmountOnHide={unmountOnHide}
        {...(ariaLabel === undefined ? {} : { "aria-label": ariaLabel })}
        data-slot="popover"
        className={cn(
          "max-w-[calc(100vw-24px)] rounded-2xl border border-border bg-popover p-3 text-[length:var(--ui-font-label)] text-popover-foreground shadow-md outline-none",
          className,
        )}
      >
        {children}
      </OverlayPopover>
    </PopoverProvider>
  );
}
