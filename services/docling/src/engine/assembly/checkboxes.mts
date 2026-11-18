// docling-pdf 2.45.7 assemble.rs:1913-2146 (MIT).
import type {Region} from '../layout/types.mts';
import type {CheckBox, TextCell} from '../pdfium-backend/page.mts';
import {assignCells, trimStart} from './text.mts';
const f = Math.fround;
export function checkboxGlyph(character: string): boolean | null {
  if ('☐□▢◻❏❐❑❒'.includes(character) && character !== '') return false;
  if ('☑☒⊠⌧▣🗹🗷🗵'.includes(character) && character !== '') return true;
  return null;
}
export function stripCheckboxGlyph(text: string): string {
  const trimmed = trimStart(text), first = Array.from(trimmed)[0];
  return first !== undefined && checkboxGlyph(first) !== null ? trimStart(trimmed.slice(first.length)) : text;
}
type Mark = {kind: 'item'; square: number | null; checked: boolean} | {kind: 'plain'} | {kind: 'continue'};
export function splitCheckboxLines(regions: Region[], cells: readonly TextCell[], boxes: readonly CheckBox[]): void {
  if (boxes.length === 0 && !cells.some(cell => Array.from(cell.text).some(character => checkboxGlyph(character) !== null))) return;
  const owned = assignCells(regions, cells), used = boxes.map(() => false), appended: Region[] = [];
  for (let i = 0; i < owned.length; i++) {
    const mine = owned[i]!, region = {...regions[i]!}, modelCheckbox = ['checkbox_selected', 'checkbox_unselected'].includes(region.label);
    if (!(modelCheckbox || region.label === 'text' || region.label === 'list_item') || mine.length === 0) continue;
    const sorted = mine.map(index => cells[index]!).sort((a, b) => a.t - b.t || a.l - b.l);
    const rows: {box: {l: number; t: number; r: number; b: number}; cells: TextCell[]}[] = [];
    for (const cell of sorted) {
      const mid = f(f(cell.t + cell.b) / 2), row = rows.at(-1);
      if (row !== undefined && mid >= row.box.t && mid <= row.box.b) {
        row.box.l = Math.min(row.box.l, cell.l); row.box.t = Math.min(row.box.t, cell.t); row.box.r = Math.max(row.box.r, cell.r); row.box.b = Math.max(row.box.b, cell.b); row.cells.push(cell);
      } else rows.push({box: {l: cell.l, t: cell.t, r: cell.r, b: cell.b}, cells: [cell]});
    }
    const marks: Mark[] = rows.map(row => {
      const eligible = boxes.flatMap((square, k) => {
        const side = f(square.r - square.l), mid = f(f(square.t + square.b) / 2), gap = f(row.box.l - square.r);
        return !used[k] && mid >= f(row.box.t - 2) && mid <= f(row.box.b + 2) && gap >= -1 && gap <= Math.max(f(f(1.5) * side), 6) ? [k] : [];
      });
      eligible.sort((a, b) => f(row.box.l - boxes[a]!.r) - f(row.box.l - boxes[b]!.r));
      const square = eligible[0];
      if (square !== undefined) {used[square] = true; return {kind: 'item', square, checked: boxes[square]!.checked};}
      const text = row.cells.slice().sort((a, b) => a.l - b.l).map(cell => cell.text).join(''), first = Array.from(trimStart(text))[0];
      const checked = first === undefined ? null : checkboxGlyph(first), count = Array.from(text).filter(character => checkboxGlyph(character) !== null).length;
      return checked !== null && count === 1 ? {kind: 'item', square: null, checked} : count === 0 ? {kind: 'continue'} : {kind: 'plain'};
    });
    if (modelCheckbox) {const first = marks[0]; if (first?.kind === 'item') regions[i]!.label = first.checked ? 'checkbox_selected' : 'checkbox_unselected'; continue;}
    if (!marks.some(mark => mark.kind === 'item')) continue;
    const pieces: Region[] = [];
    rows.forEach((row, index) => {
      const mark = marks[index]!;
      if (mark.kind === 'item') {
        const box = {...row.box};
        if (mark.square !== null) {const square = boxes[mark.square]!; box.l = Math.min(box.l, square.l); box.t = Math.min(box.t, square.t); box.r = Math.max(box.r, square.r); box.b = Math.max(box.b, square.b);}
        pieces.push({label: mark.checked ? 'checkbox_selected' : 'checkbox_unselected', score: region.score, ...box});
      } else if (mark.kind === 'plain') pieces.push({...region, ...row.box});
      else {
        const previous = pieces.at(-1);
        if (previous === undefined) pieces.push({...region, ...row.box});
        else {previous.l = Math.min(previous.l, row.box.l); previous.t = Math.min(previous.t, row.box.t); previous.r = Math.max(previous.r, row.box.r); previous.b = Math.max(previous.b, row.box.b);}
      }
    });
    const first = pieces.shift(); if (first !== undefined) regions[i] = first; appended.push(...pieces);
  }
  regions.push(...appended);
}
