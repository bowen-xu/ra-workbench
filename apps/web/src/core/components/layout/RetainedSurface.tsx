import type { ComponentPropsWithoutRef, Ref } from "react";
import "./RetainedSurface.css";

export type RetainedSurfaceStageElement = "div" | "main" | "section";

export interface RetainedSurfaceStageProps extends ComponentPropsWithoutRef<"div"> {
  readonly as?: RetainedSurfaceStageElement;
  readonly ref?: Ref<HTMLElement>;
}

/**
 * Isolated positioning stage (`isolation: isolate`) for stacked retained
 * surfaces so inactive surfaces (`z-index: -1`) never bleed behind ancestor chrome.
 */
export function RetainedSurfaceStage({
  as = "div",
  className,
  children,
  ref,
  ...rest
}: RetainedSurfaceStageProps): React.JSX.Element {
  const Tag = as;
  const combinedClassName = className ? `retained-surface-stage ${className}` : "retained-surface-stage";
  return (
    <Tag
      {...rest}
      ref={ref as Ref<HTMLDivElement>}
      className={combinedClassName}
    >
      {children}
    </Tag>
  );
}

export interface RetainedSurfaceProps extends Omit<ComponentPropsWithoutRef<"div">, "hidden"> {
  /** Whether this retained surface is currently active and visible. */
  readonly active: boolean;
  /** Optional extra inert guard (e.g. plugin presentation blocked) combined with `!active`. */
  readonly inert?: boolean;
  readonly ref?: Ref<HTMLDivElement>;
}

/**
 * Retained surface hosted inside a `<RetainedSurfaceStage>`.
 * Synchronizes `hidden`, `inert`, and `data-retained-active` so inactive
 * surfaces are skipped by `content-visibility: hidden`, hidden visually via
 * `visibility: hidden`, and excluded from keyboard focus / accessibility trees.
 */
export function RetainedSurface({
  active,
  inert = false,
  className,
  children,
  ref,
  ...rest
}: RetainedSurfaceProps): React.JSX.Element {
  const combinedClassName = className ? `retained-surface ${className}` : "retained-surface";
  return (
    <div
      {...rest}
      ref={ref}
      className={combinedClassName}
      hidden={!active}
      inert={!active || inert}
      data-retained-active={active ? "true" : "false"}
    >
      {children}
    </div>
  );
}
