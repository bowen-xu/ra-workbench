import { Check, ChevronDown } from "lucide-react";
import type { ComponentProps } from "react";
import { ActionMenu, ActionMenuItem } from "../../components/ActionMenu";
import { cn } from "../utils";

export interface UiSelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export type UiSelectSize = "sm" | "md";

export interface UiSelectProps<T extends string = string> {
  readonly value: T | undefined;
  readonly onValueChange: (value: T) => void;
  readonly options: readonly UiSelectOption<T>[];
  readonly placeholder?: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly size?: UiSelectSize;
  readonly placement?: ComponentProps<typeof ActionMenu>["placement"];
  readonly className?: string;
  readonly triggerClassName?: string;
  readonly contentClassName?: string;
}

const SELECT_TRIGGER_SIZE: Record<UiSelectSize, string> = {
  sm: "h-7 px-2.5 text-[length:var(--ui-font-meta)]",
  md: "h-8 px-3 text-[length:var(--ui-font-label)]",
};

/** Compact Rhea select dropdown built strictly on ActionMenu + ActionMenuItem. */
export function UiSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  placeholder = "请选择",
  label,
  disabled = false,
  size = "md",
  placement = "bottom-start",
  className,
  triggerClassName,
  contentClassName,
}: UiSelectProps<T>): React.JSX.Element {
  const selected = options.find((option) => option.value === value);

  return (
    <ActionMenu
      label={label}
      showTitle={false}
      portal
      disabled={disabled}
      placement={placement}
      className={cn("inline-flex", className)}
      triggerClassName={cn(
        "inline-flex min-w-[140px] cursor-pointer items-center justify-between gap-2 rounded-2xl border border-transparent bg-input/50 text-foreground transition-colors outline-none hover:bg-input/75 aria-expanded:bg-input/75 dark:bg-input/30 dark:hover:bg-input/50 disabled:pointer-events-none disabled:opacity-50",
        SELECT_TRIGGER_SIZE[size],
        triggerClassName,
      )}
      contentClassName={cn(
        "min-w-[180px] rounded-2xl border border-border bg-popover p-1 text-popover-foreground shadow-md outline-none",
        contentClassName,
      )}
      trigger={
        <>
          <span className={cn("min-w-0 truncate", selected === undefined && "text-muted-foreground")}>
            {selected?.label ?? placeholder}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </>
      }
    >
      {options.map((option) => {
        const isSelected = option.value === value;
        return (
          <ActionMenuItem
            key={option.value}
            disabled={option.disabled ?? false}
            aria-checked={isSelected}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "flex w-full cursor-pointer items-start gap-2 rounded-xl px-2.5 py-1.5 text-left text-[length:var(--ui-font-label)] text-popover-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground data-[active-item]:bg-accent data-[active-item]:text-accent-foreground disabled:pointer-events-none disabled:opacity-45",
              isSelected && "font-medium",
            )}
          >
            <span className="mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center text-primary">
              {isSelected && <Check className="size-3.5" aria-hidden="true" />}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{option.label}</span>
              {option.description !== undefined && (
                <span className="truncate text-[length:var(--ui-font-caption)] font-normal text-muted-foreground">
                  {option.description}
                </span>
              )}
            </span>
          </ActionMenuItem>
        );
      })}
    </ActionMenu>
  );
}
