import type { ReactNode } from "react";
import { cn } from "../utils";
import {
  UiDialog,
  UiDialogDescription,
  UiDialogFooter,
  UiDialogHeader,
  UiDialogTitle,
} from "./UiDialog";

export type UiAlertDialogVariant = "primary" | "destructive";

export interface UiAlertDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly variant?: UiAlertDialogVariant;
  readonly onConfirm: () => void | Promise<void>;
  readonly onCancel?: () => void;
  readonly confirmDisabled?: boolean;
  readonly confirmAction?: ReactNode;
  readonly cancelAction?: ReactNode;
  readonly children?: ReactNode;
  readonly className?: string;
}

/** Confirmation dialog preset built on UiDialog with primary/destructive action slots. */
export function UiAlertDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  variant = "primary",
  onConfirm,
  onCancel,
  confirmDisabled = false,
  confirmAction,
  cancelAction,
  children,
  className,
}: UiAlertDialogProps): React.JSX.Element {
  const handleCancel = () => {
    onCancel?.();
    onOpenChange(false);
  };

  return (
    <UiDialog
      open={open}
      onOpenChange={onOpenChange}
      role="alertdialog"
      size="sm"
      showCloseButton={false}
      hideOnInteractOutside={false}
      {...(className === undefined ? {} : { className })}
    >
      <UiDialogHeader className="pr-0">
        <UiDialogTitle>{title}</UiDialogTitle>
        {description !== undefined && <UiDialogDescription>{description}</UiDialogDescription>}
      </UiDialogHeader>
      {children}
      <UiDialogFooter>
        {cancelAction ?? (
          <button
            type="button"
            onClick={handleCancel}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-4xl border border-border bg-background px-3 text-[length:var(--ui-font-label)] font-medium text-foreground transition-colors outline-none hover:bg-muted"
          >
            {cancelLabel}
          </button>
        )}
        {confirmAction ?? (
          <button
            type="button"
            disabled={confirmDisabled}
            onClick={() => {
              void onConfirm();
            }}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center justify-center rounded-4xl border-0 px-3 text-[length:var(--ui-font-label)] font-medium transition-colors outline-none disabled:pointer-events-none disabled:opacity-50",
              variant === "destructive"
                ? "bg-destructive text-white hover:bg-destructive/90"
                : "bg-primary text-primary-foreground hover:bg-primary/90",
            )}
          >
            {confirmLabel}
          </button>
        )}
      </UiDialogFooter>
    </UiDialog>
  );
}
