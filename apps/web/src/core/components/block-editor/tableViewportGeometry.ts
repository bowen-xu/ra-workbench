/** Horizontal viewport geometry helpers for wide tables scrolled inside `.tableWrapper`. */

function hasMeasuredWidth(rect: DOMRect): boolean {
  return Number.isFinite(rect.width) && rect.width > 0;
}

/** Clip `rect` horizontally to `[bounds.left, bounds.right]` while keeping vertical geometry intact. */
export function clipRectHorizontally(rect: DOMRect, bounds: DOMRect): DOMRect {
  if (!hasMeasuredWidth(bounds)) return rect;
  const left = Math.min(Math.max(rect.left, bounds.left), bounds.right);
  const right = Math.max(Math.min(rect.right, bounds.right), left);
  return new DOMRect(left, rect.top, right - left, rect.height);
}

/** Clamp a horizontal pointer coordinate to `[bounds.left, bounds.right]`. */
export function clampHorizontalCoord(x: number, bounds: DOMRect): number {
  if (!hasMeasuredWidth(bounds)) return x;
  return Math.min(Math.max(x, bounds.left), bounds.right);
}

/** Visible bounding rect of a table element clipped to its `.tableWrapper` horizontal scroll viewport. */
export function visibleTableRect(tableElement: Element): DOMRect {
  const tableRect = tableElement.getBoundingClientRect();
  const wrapper = tableElement.closest(".tableWrapper");
  if (!wrapper) return tableRect;
  return clipRectHorizontally(tableRect, wrapper.getBoundingClientRect());
}

/** Visible bounding rect of a table cell clipped to its owning `.tableWrapper` horizontal scroll viewport. */
export function visibleTableCellRect(cellElement: Element, tableElement?: Element): DOMRect {
  const cellRect = cellElement.getBoundingClientRect();
  const wrapper = tableElement?.closest(".tableWrapper") ?? cellElement.closest(".tableWrapper");
  if (!wrapper) return cellRect;
  return clipRectHorizontally(cellRect, wrapper.getBoundingClientRect());
}
