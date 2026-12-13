import { DialogDescription, DialogHeading, type DialogProps } from "@ariakit/react";
import { X } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Dialog as OverlayDialog } from "../../components/overlay/OverlayDialog";
import { cn } from "../utils";

export type UiDialogSize = "sm" | "md" | "lg";

export interface UiDialogProps extends Omit<DialogProps, "backdrop" | "className" | "onClose" | "open"> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly size?: UiDialogSize;
  readonly showCloseButton?: boolean;
  readonly closeLabel?: string;
  readonly backdropClassName?: string;
  readonly className?: string;
  readonly children?: ReactNode;
}

const DIALOG_SIZE_CLASS: Record<UiDialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
};

/** Rhea + Olive modal surface built strictly on the managed OverlayDialog boundary. */
export function UiDialog({
  open,
  onOpenChange,
  size = "md",
  showCloseButton = true,
  closeLabel = "关闭",
  backdropClassName,
  className,
  children,
  ...props
}: UiDialogProps): React.JSX.Element {
  return (
    <OverlayDialog
      {...props}
      open={open}
      onClose={() => onOpenChange(false)}
      backdrop={
        <div
          data-slot="dialog-backdrop"
          className={cn(
            "fixed inset-0 bg-foreground/20 backdrop-blur-[2px] transition-opacity duration-150 dark:bg-black/50",
            backdropClassName,
          )}
        />
      }
      data-slot="dialog"
      className={cn(
        "fixed left-1/2 top-1/2 flex max-h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-2xl border border-border bg-popover p-5 text-popover-foreground shadow-lg transition-all duration-150 outline-none",
        DIALOG_SIZE_CLASS[size],
        className,
      )}
    >
      {showCloseButton && (
        <button
          type="button"
          aria-label={closeLabel}
          onClick={() => onOpenChange(false)}
          className="absolute right-3.5 top-3.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-4xl text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      )}
      {children}
    </OverlayDialog>
  );
}

export type UiDialogHeaderProps = ComponentProps<"div">;

export function UiDialogHeader({ className, ...props }: UiDialogHeaderProps): React.JSX.Element {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 pr-6 text-left", className)}
      {...props}
    />
  );
}

export type UiDialogTitleProps = ComponentProps<"h2">;

export function UiDialogTitle({ className, ...props }: UiDialogTitleProps): React.JSX.Element {
  return (
    <DialogHeading
      data-slot="dialog-title"
      render={<h2 {...props} />}
      className={cn(
        "m-0 text-[length:var(--ui-font-body)] font-semibold leading-snug tracking-tight text-popover-foreground",
        className,
      )}
    />
  );
}

export type UiDialogDescriptionProps = ComponentProps<"p">;

export function UiDialogDescription({ className, ...props }: UiDialogDescriptionProps): React.JSX.Element {
  return (
    <DialogDescription
      data-slot="dialog-description"
      render={<p {...props} />}
      className={cn(
        "m-0 text-[length:var(--ui-font-label)] leading-relaxed text-muted-foreground",
        className,
      )}
    />
  );
}

export type UiDialogFooterProps = ComponentProps<"div">;

export function UiDialogFooter({ className, ...props }: UiDialogFooterProps): React.JSX.Element {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-wrap items-center justify-end gap-2 pt-1", className)}
      {...props}
    />
  );
}
