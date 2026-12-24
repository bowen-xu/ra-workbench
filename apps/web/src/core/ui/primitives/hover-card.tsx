import * as React from "react";
import { HoverCard as HoverCardPrimitive } from "radix-ui";

import { OverlayScopeContext } from "../../components/overlay/overlayScope";
import { cn } from "../utils";

export type HoverCardProps = React.ComponentProps<typeof HoverCardPrimitive.Root>;
export type HoverCardTriggerProps = React.ComponentProps<typeof HoverCardPrimitive.Trigger>;
export type HoverCardContentProps = React.ComponentProps<typeof HoverCardPrimitive.Content>;

function HoverCard({
  openDelay = 180,
  closeDelay = 120,
  ...props
}: HoverCardProps) {
  return (
    <HoverCardPrimitive.Root
      data-slot="hover-card"
      openDelay={openDelay}
      closeDelay={closeDelay}
      {...props}
    />
  );
}

function HoverCardTrigger({
  ...props
}: HoverCardTriggerProps) {
  return (
    <HoverCardPrimitive.Trigger
      data-slot="hover-card-trigger"
      {...props}
    />
  );
}

function HoverCardContent({
  className,
  align = "center",
  sideOffset = 6,
  ...props
}: HoverCardContentProps) {
  const scope = React.useContext(OverlayScopeContext);
  return (
    <HoverCardPrimitive.Portal
      data-slot="hover-card-portal"
      {...(scope?.root ? { container: scope.root } : {})}
    >
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          "pointer-events-auto w-72 origin-(--radix-hover-card-content-transform-origin) rounded-2xl border border-border bg-popover p-3 text-[length:var(--ui-font-meta,12px)] text-popover-foreground shadow-md outline-hidden data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1",
          scope?.root
            ? "z-[var(--overlay-popup-level,3)]"
            : "z-[calc(var(--overlay-page-base,200)+var(--overlay-popup-level,3))]",
          className,
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  );
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
