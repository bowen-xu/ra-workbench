// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  clampHorizontalCoord,
  clipRectHorizontally,
  visibleTableCellRect,
  visibleTableRect,
} from "./tableViewportGeometry";

describe("tableViewportGeometry", () => {
  it("preserves geometry when table fits inside its scroll wrapper", () => {
    const bounds = new DOMRect(100, 40, 600, 200);
    const table = new DOMRect(109, 49, 320, 120);
    const clipped = clipRectHorizontally(table, bounds);
    expect({ x: clipped.x, y: clipped.y, width: clipped.width, height: clipped.height }).toEqual({
      x: 109,
      y: 49,
      width: 320,
      height: 120,
    });
  });

  it("clips a wide table overflowing to the right at scrollLeft=0", () => {
    const bounds = new DOMRect(100, 40, 600, 200);
    const table = new DOMRect(109, 49, 980, 120);
    const clipped = clipRectHorizontally(table, bounds);
    expect({ x: clipped.x, y: clipped.y, width: clipped.width, height: clipped.height }).toEqual({
      x: 109,
      y: 49,
      width: 591,
      height: 120,
    });
  });

  it("clips a wide table scrolled past the left edge so handles never leak into the left gutter", () => {
    const bounds = new DOMRect(100, 40, 600, 200);
    const table = new DOMRect(19, 49, 980, 120);
    const clipped = clipRectHorizontally(table, bounds);
    expect({ x: clipped.x, y: clipped.y, width: clipped.width, height: clipped.height }).toEqual({
      x: 100,
      y: 49,
      width: 600,
      height: 120,
    });
  });

  it("clamps completely off-viewport cells to the nearest viewport boundary with zero width", () => {
    const bounds = new DOMRect(100, 40, 600, 200);
    const offLeft = clipRectHorizontally(new DOMRect(-120, 49, 80, 40), bounds);
    expect({ x: offLeft.x, width: offLeft.width }).toEqual({ x: 100, width: 0 });
    const offRight = clipRectHorizontally(new DOMRect(760, 49, 80, 40), bounds);
    expect({ x: offRight.x, width: offRight.width }).toEqual({ x: 700, width: 0 });
  });

  it("clips table and cell elements against their ancestor .tableWrapper", () => {
    const wrapper = document.createElement("div");
    wrapper.className = "tableWrapper";
    const table = document.createElement("table");
    const tbody = document.createElement("tbody");
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    tr.append(td);
    tbody.append(tr);
    table.append(tbody);
    wrapper.append(table);

    wrapper.getBoundingClientRect = () => new DOMRect(100, 50, 500, 180);
    tbody.getBoundingClientRect = () => new DOMRect(20, 59, 900, 120);
    td.getBoundingClientRect = () => new DOMRect(20, 59, 140, 40);

    const visTable = visibleTableRect(tbody);
    expect({ x: visTable.x, width: visTable.width }).toEqual({ x: 100, width: 500 });

    const visCell = visibleTableCellRect(td, tbody);
    expect({ x: visCell.x, width: visCell.width }).toEqual({ x: 100, width: 60 });

    expect(clampHorizontalCoord(40, visTable)).toBe(100);
    expect(clampHorizontalCoord(680, visTable)).toBe(600);
    expect(clampHorizontalCoord(320, visTable)).toBe(320);
  });

  it("falls back to unclipped rect when bounds have not been laid out (width === 0)", () => {
    const rect = new DOMRect(120, 49, 400, 120);
    expect(clipRectHorizontally(rect, new DOMRect(0, 0, 0, 0))).toBe(rect);
    expect(clampHorizontalCoord(250, new DOMRect(0, 0, 0, 0))).toBe(250);
  });
});
