/** Shared workbench capability; implementation and lifecycle remain owned by Core. */
export { retainRowSelectionIds, updateRowSelection } from "../components/selection/rowSelection";
export type { RowSelectionInput, RowSelectionResult } from "../components/selection/rowSelection";
export {
  isElementEffectivelyVisible,
  useVisibleLayoutMeasurement,
  visibleLayoutRect,
} from "../components/layout/useVisibleLayoutMeasurement";
export type { VisibleLayoutMeasurementOptions } from "../components/layout/useVisibleLayoutMeasurement";
export {
  DEFAULT_VIRTUAL_LIST_INITIAL_COUNT,
  useVirtualListWindow,
} from "../components/layout/useVirtualListWindow";
export type {
  ScrollToVirtualListItemOptions,
  UseVirtualListWindowOptions,
  VirtualListVerticalSpanRange,
  VirtualListWindowResult,
  VirtualListWindowRow,
} from "../components/layout/useVirtualListWindow";
export { useDeferredActiveSync } from "../components/layout/useDeferredActiveSync";
export type {
  DeferredActiveSyncContext,
  DeferredActiveSyncReason,
  DeferredActiveSyncResult,
  UseDeferredActiveSyncOptions,
} from "../components/layout/useDeferredActiveSync";
export { RetainedSurface, RetainedSurfaceStage } from "../components/layout/RetainedSurface";
export type {
  RetainedSurfaceProps,
  RetainedSurfaceStageElement,
  RetainedSurfaceStageProps,
} from "../components/layout/RetainedSurface";
export { useLazyVisibleActivation } from "../components/layout/useLazyVisibleActivation";
export type { LazyVisibleActivation, UseLazyVisibleActivationOptions } from "../components/layout/useLazyVisibleActivation";
export { startMarqueeSelection } from "../components/selection/marqueeSelection";
export type { MarqueePoint } from "../components/selection/marqueeSelection";
export { createMarqueeHitTest } from "../components/selection/marqueeHitTest";
export { listWindowBoundary, listWindowOffsets, listWindowRange } from "../components/layout/listWindowGeometry";
export { useNestedScrollRegion, useNestedWheelScroll } from "../components/scroll/useNestedWheelScroll";
export { useScrollEdges } from "../components/scroll/useScrollEdges";
