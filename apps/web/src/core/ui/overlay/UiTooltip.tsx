import type { ReactElement, ReactNode } from "react";
import { ControlHint } from "../../components/ControlHint";
import { cn } from "../utils";

export interface UiTooltipProps {
  readonly children: ReactElement;
  readonly content: ReactNode;
  readonly shortcut?: ReactNode;
  readonly wrap?: boolean;
  readonly preferSidePlacement?: boolean;
  readonly placement?: "top" | "bottom" | "left" | "right";
  readonly className?: string;
}

/** Rhea + Olive tooltip adapter wrapping ControlHint. */
export function UiTooltip({
  children,
  content,
  shortcut,
  wrap,
  preferSidePlacement,
  placement,
  className,
}: UiTooltipProps): React.JSX.Element {
  return (
    <ControlHint
      content={content}
      {...(shortcut === undefined ? {} : { shortcut })}
      {...(wrap === undefined ? {} : { wrap })}
      {...(preferSidePlacement === undefined ? {} : { preferSidePlacement })}
      {...(placement === undefined ? {} : { placement })}
      tooltipClassName={cn(
        "rounded-lg border border-border bg-popover text-popover-foreground shadow-md",
        className,
      )}
    >
      {children}
    </ControlHint>
  );
}
