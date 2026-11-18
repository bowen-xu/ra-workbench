// docling-pdf 2.45.7 assemble.rs:2422-2553,2869-3025 (MIT).
import {TableStructure, type Box4, type TableCell} from '../document.mts';
import type {Region} from '../layout/types.mts';
import type {TextCell} from '../pdfium-backend/page.mts';
import {area, inter, isTableLike} from './overlap.mts';
import {trimText} from './text.mts';
const f = Math.fround;
export interface TableGrid {rows: string[][]; cells: TableCell[];}
export function reconstructTable(region: Region, cells: readonly TextCell[]): string[][] {
  const inside = cells.filter(cell => f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.5));
  if (inside.length === 0) return [];
  inside.sort((a, b) => a.t - b.t);
  const rows: {centre: number; cells: TextCell[]}[] = [];
  for (const cell of inside) {
    const centre = f(f(cell.t + cell.b) / 2), height = Math.max(Math.abs(f(cell.b - cell.t)), 1), row = rows.at(-1);
    if (row !== undefined && Math.abs(f(centre - row.centre)) < f(height * f(0.7))) row.cells.push(cell);
    else rows.push({centre, cells: [cell]});
  }
  const heights = inside.map(cell => Math.abs(f(cell.b - cell.t))).sort((a, b) => a - b), tolerance = f(Math.max(heights[Math.floor(heights.length / 2)]!, 4) * f(1.5));
  const starts: number[] = [];
  for (const left of inside.map(cell => cell.l).sort((a, b) => a - b)) {const last = starts.at(-1); if (last === undefined || f(left - last) > tolerance) starts.push(left);}
  const columns = Math.max(starts.length, 1);
  return rows.map(row => {
    row.cells.sort((a, b) => a.l - b.l);
    const values: string[] = Array(columns).fill('');
    for (const cell of row.cells) {
      let index = 0; for (let i = starts.length - 1; i >= 0; i--) if (f(cell.l + f(tolerance * f(0.5))) >= starts[i]!) {index = Math.min(i, columns - 1); break;}
      const text = trimText(cell.text).replace(/[\u0002\u00ad]/gu, '');
      values[index] = values[index] === '' ? text : `${values[index]} ${text}`;
    }
    return values;
  });
}
export function geometricTableIsReliable(rows: readonly (readonly string[])[]): boolean {
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (rows.length < 2 || columns < 2) return false;
  const filled = rows.reduce((sum, row) => sum + row.filter(cell => trimText(cell) !== '').length, 0);
  if (f(filled) < f(f(0.6) * f(rows.length * columns))) return false;
  if (rows.length >= 3) for (let column = 0; column < columns; column++) if (rows.filter(row => row[column] !== undefined && trimText(row[column]!) !== '').length <= 1) return false;
  return true;
}
export function regionCellBbox(region: Region, cells: readonly TextCell[]): Box4 | null {
  let box: Box4 | null = null;
  for (const cell of cells) {
    if (f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) <= f(0.5)) continue;
    box = box === null ? [cell.l, cell.t, cell.r, cell.b] : [Math.min(box[0], cell.l), Math.min(box[1], cell.t), Math.max(box[2], cell.r), Math.max(box[3], cell.b)];
  }
  return box;
}
export function matchPictureToCell(picture: Region, cells: readonly TableCell[]): readonly [number, number] | null {
  const ownArea = Math.max(area(picture.l, picture.t, picture.r, picture.b), 1);
  const eligible: [number, number][] = [];
  cells.forEach((cell, i) => {if (cell.bbox === null) return; const [l, t, r, b] = cell.bbox, coverage = f(inter(picture, l, t, r, b) / ownArea); if (coverage >= f(0.8)) eligible.push([coverage, i]);});
  if (eligible.length === 0) return null;
  const rowCentres = new Map<number, number[]>(), columnCentres = new Map<number, number[]>();
  for (const cell of cells) {
    if (cell.bbox === null) continue;
    const box = cell.bbox;
    for (let row = cell.startRow; row < cell.startRow + cell.rowSpan; row++) {const values = rowCentres.get(row) ?? []; values.push(f(f(box[1] + box[3]) / 2)); rowCentres.set(row, values);}
    for (let col = cell.startCol; col < cell.startCol + cell.colSpan; col++) {const values = columnCentres.get(col) ?? []; values.push(f(f(box[0] + box[2]) / 2)); columnCentres.set(col, values);}
  }
  const nearest = (centres: Map<number, number[]>, target: number): number | null => {
    let best: readonly [number, number] | null = null;
    for (const [index, values] of [...centres].sort((a, b) => a[0] - b[0])) {
      values.sort((a, b) => a - b); const half = Math.floor(values.length / 2);
      const median = values.length % 2 === 1 ? values[half]! : f(f(values[half - 1]! + values[half]!) / 2), distance = Math.abs(f(median - target));
      if (best === null || distance < best[1]) best = [index, distance];
    }
    return best?.[0] ?? null;
  };
  const row = nearest(rowCentres, f(f(picture.t + picture.b) / 2)), column = nearest(columnCentres, f(f(picture.l + picture.r) / 2));
  const logical = eligible.filter(([, index]) => {const cell = cells[index]!; return row !== null && cell.startRow <= row && row < cell.startRow + cell.rowSpan && column !== null && cell.startCol <= column && column < cell.startCol + cell.colSpan;});
  return (logical.length === 0 ? eligible : logical).reduce((a, b) => b[0] > a[0] || b[0] === a[0] && b[1] > a[1] ? b : a);
}
export function matchTablePictures(regions: readonly Region[], grids: readonly (TableGrid | null)[], captions: readonly (number | null)[]): Map<number, [number, number[]][]> {
  const result = new Map<number, [number, number[]][]>();
  regions.forEach((picture, p) => {
    if (picture.label !== 'picture' || captions[p] != null) return;
    const ownArea = Math.max(area(picture.l, picture.t, picture.r, picture.b), 1);
    let best: readonly [number, number, number] | null = null;
    regions.forEach((table, t) => {
      const grid = grids[t]; if (!isTableLike(table.label) || grid == null) return;
      if (f(inter(picture, table.l, table.t, table.r, table.b) / ownArea) < f(0.8)) return;
      const cell = matchPictureToCell(picture, grid.cells); if (cell !== null && (best === null || cell[0] > best[0])) best = [cell[0], t, cell[1]];
    });
    if (best !== null) {
      const [, t, cell] = best as readonly [number, number, number], entries = result.get(t) ?? [], entry = entries.find(([index]) => index === cell);
      if (entry !== undefined) entry[1].push(p); else entries.push([cell, [p]]);
      result.set(t, entries);
    }
  });
  return result;
}
export function structureFromCells(cells: readonly TableCell[], rows: number, columns: number): TableStructure {
  const grid = (): boolean[][] => Array.from({length: rows}, () => Array<boolean>(columns).fill(false)), structure = new TableStructure();
  structure.colContinuation = grid(); structure.rowContinuation = grid(); structure.rowHeader = grid(); structure.colHeader = grid();
  for (const cell of cells) for (let row = cell.startRow; row < Math.min(cell.startRow + cell.rowSpan, rows); row++) for (let col = cell.startCol; col < Math.min(cell.startCol + cell.colSpan, columns); col++) {
    structure.colContinuation[row]![col] = col > cell.startCol; structure.rowContinuation[row]![col] = row > cell.startRow;
    structure.rowHeader[row]![col] = cell.rowHeader; structure.colHeader[row]![col] = cell.columnHeader;
  }
  return structure;
}
