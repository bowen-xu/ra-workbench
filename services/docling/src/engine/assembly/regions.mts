// docling-pdf 2.45.7 assemble.rs:758-1131,2166-2242 (MIT).
import type {Region} from '../layout/types.mts';
import type {TextCell} from '../pdfium-backend/page.mts';
import {area, claimsCells, inter, isTableLike, isWrapper} from './overlap.mts';
import {assignCells, regionText, trimText} from './text.mts';
const f = Math.fround;
function replace(regions: Region[], result: Region[]): void {regions.splice(0, regions.length, ...result);}
export function layoutCellCoverage(regions: readonly Region[], cells: readonly TextCell[]): number {
  let total = 0, covered = 0;
  for (const cell of cells) {
    if (trimText(cell.text) === '') continue;
    total++;
    const ca = Math.max(area(cell.l, cell.t, cell.r, cell.b), 1);
    if (regions.some(region => f(inter(region, cell.l, cell.t, cell.r, cell.b) / ca) > f(0.2))) covered++;
  }
  return total === 0 ? 1 : f(covered / total);
}
export function addOrphanRegions(regions: Region[], cells: readonly TextCell[]): void {
  const orphans = cells.filter(cell => trimText(cell.text) !== '' && !regions.some(region => claimsCells(region)
    && f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.2)));
  orphans.sort((a, b) => a.t - b.t || a.l - b.l);
  const merged: Region[] = [];
  for (const cell of orphans) {
    const height = Math.max(Math.abs(f(cell.b - cell.t)), 1), last = merged.at(-1);
    if (last !== undefined) {
      const sameLine = Math.abs(f(last.t - cell.t)) < f(height * f(0.5));
      const touching = cell.l <= f(last.r + height) && cell.l >= f(last.l - height);
      const lastHeight = Math.max(Math.abs(f(last.b - last.t)), 1), comparable = height <= f(4 * lastHeight) && lastHeight <= f(4 * height);
      if (sameLine && touching && comparable) {
        last.l = Math.min(last.l, cell.l); last.r = Math.max(last.r, cell.r); last.t = Math.min(last.t, cell.t); last.b = Math.max(last.b, cell.b); continue;
      }
    }
    merged.push({label: 'text', score: 0, l: cell.l, t: cell.t, r: cell.r, b: cell.b});
  }
  regions.push(...merged);
}
export function recoverTextPanels(regions: Region[], cells: readonly TextCell[]): void {
  const captioned = regions.map(region => region.label === 'picture' && regions.some(caption => caption.label === 'caption'
    && f(Math.min(caption.r, region.r) - Math.max(caption.l, region.l)) > 0
    && (caption.t >= region.b ? f(caption.t - region.b) : region.t >= caption.b ? f(region.t - caption.b) : Number.MAX_VALUE) <= 25));
  const output: Region[] = [], demotedParagraphs: Region[] = [], demotedBoxes: Region[] = [];
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i]!;
    if (region.label !== 'picture' || captioned[i]) {output.push(region); continue;}
    const inside = cells.filter(cell => trimText(cell.text) !== ''
      && f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.5));
    const lines: {t: number; b: number; l: number; r: number}[] = [];
    for (const cell of inside) {
      const top = Math.min(cell.t, cell.b), bottom = Math.max(cell.t, cell.b);
      const line = lines.find(line => f(Math.min(bottom, line.b) - Math.max(top, line.t))
        > f(f(0.5) * Math.max(Math.min(f(bottom - top), f(line.b - line.t)), 1)));
      if (line !== undefined) {line.t = Math.min(line.t, top); line.b = Math.max(line.b, bottom); line.l = Math.min(line.l, cell.l); line.r = Math.max(line.r, cell.r);}
      else lines.push({t: top, b: bottom, l: cell.l, r: cell.r});
    }
    if (lines.length < 3) {output.push(region); continue;}
    const panelWidth = Math.max(f(region.r - region.l), 1);
    const coverage = f(inside.reduce((sum, cell) => f(sum + area(cell.l, cell.t, cell.r, cell.b)), 0) / Math.max(area(region.l, region.t, region.r, region.b), 1));
    const widths = lines.map(line => f(line.r - line.l)).sort((a, b) => a - b);
    const heights = lines.map(line => f(line.b - line.t)).sort((a, b) => a - b), median = Math.max(heights[Math.floor(heights.length / 2)]!, 1);
    const deviations = heights.map(height => Math.abs(f(height - median))).sort((a, b) => a - b);
    const uniform = deviations[Math.floor(deviations.length / 2)]! <= f(f(0.35) * median);
    if (!(coverage >= f(0.2) && widths[Math.floor(widths.length / 2)]! >= f(f(0.45) * panelWidth) && uniform)) {output.push(region); continue;}
    lines.sort((a, b) => a.t - b.t);
    const gaps = lines.slice(1).map((line, i) => Math.max(f(line.t - lines[i]!.b), 0)).sort((a, b) => a - b);
    const leading = gaps.length === 0 ? 0 : gaps[Math.floor(gaps.length / 2)]!, boundary = Math.max(f(f(1.8) * leading), f(f(0.75) * median));
    let paragraph: Region | null = null;
    for (const line of lines) {
      if (paragraph !== null && f(line.t - paragraph.b) <= boundary) {
        paragraph.l = Math.min(paragraph.l, line.l); paragraph.r = Math.max(paragraph.r, line.r); paragraph.b = Math.max(paragraph.b, line.b);
      } else {if (paragraph !== null) demotedParagraphs.push(paragraph); paragraph = {label: 'text', score: region.score, ...line};}
    }
    if (paragraph !== null) demotedParagraphs.push(paragraph);
    demotedBoxes.push(region);
  }
  const kept = demotedBoxes.length === 0 ? output : output.filter(region => region.label === 'picture' || isWrapper(region.label)
    || !demotedBoxes.some(box => f(inter(region, box.l, box.t, box.r, box.b) / Math.max(area(region.l, region.t, region.r, region.b), 1)) > f(0.5)));
  const paragraphs = demotedParagraphs.filter(paragraph => !kept.some(region => isTableLike(region.label)
    && f(inter(paragraph, region.l, region.t, region.r, region.b) / Math.max(area(paragraph.l, paragraph.t, paragraph.r, paragraph.b), 1)) > f(0.8)));
  replace(regions, [...kept, ...paragraphs]);
}
export function dropFullPagePictures(regions: Region[], width: number, height: number): void {
  const pageArea = Math.max(f(width * height), 1);
  replace(regions, regions.filter(region => region.label !== 'picture' || f(area(region.l, region.t, region.r, region.b) / pageArea) <= f(0.9)));
}
export function dropFalsePictures(regions: Region[], cells: readonly TextCell[], width: number, height: number): void {
  if (cells.every(cell => trimText(cell.text) === '')) return;
  if (regions.filter(region => region.label !== 'picture' && trimText(regionText(region, cells)) !== '').length < 2) return;
  const pageArea = Math.max(f(width * height), 1);
  replace(regions, regions.filter(region => region.label !== 'picture' || region.score >= f(0.5)
    || f(area(region.l, region.t, region.r, region.b) / pageArea) >= f(0.25)
    || cells.some(cell => trimText(cell.text) !== '' && f(inter(region, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.5))));
}
export function isPageNumber(region: Region, cells: readonly TextCell[], pageHeight: number): boolean {
  const text = trimText(regionText(region, cells));
  return /^[0-9]+$/u.test(text) && Math.abs(f(region.b - region.t)) < 30 && (region.t < f(pageHeight * f(0.12)) || region.b > f(pageHeight * f(0.88)));
}
export function fitRegionsToCells(regions: Region[], cells: readonly TextCell[]): void {
  if (!cells.some(cell => trimText(cell.text) !== '')) return;
  for (let pass = 0; pass < 3; pass++) {
    const owned = assignCells(regions, cells), fitted: Region[] = [];
    regions.forEach((region, i) => {
      if (!claimsCells(region)) {fitted.push({...region}); return;}
      const indices = owned[i]!;
      if (indices.length === 0) {if (region.label === 'formula') fitted.push({...region}); return;}
      fitted.push({...region, l: Math.min(...indices.map(i => cells[i]!.l)), t: Math.min(...indices.map(i => cells[i]!.t)), r: Math.max(...indices.map(i => cells[i]!.r)), b: Math.max(...indices.map(i => cells[i]!.b))});
    });
    let changed = fitted.length !== regions.length;
    const drop = fitted.map(() => false);
    for (let i = 0; i < fitted.length; i++) {
      const orphan = fitted[i]!; if (!(orphan.score === 0 && orphan.label === 'text')) continue;
      const ownArea = Math.max(area(orphan.l, orphan.t, orphan.r, orphan.b), 1);
      let best: readonly [number, number] | null = null;
      for (let j = 0; j < fitted.length; j++) {
        const host = fitted[j]!; if (i === j || drop[j] || host.score === 0 || !claimsCells(host)) continue;
        const overlap = f(inter(host, orphan.l, orphan.t, orphan.r, orphan.b) / ownArea);
        if (overlap > f(0.8) && (best === null || overlap > best[1])) best = [j, overlap];
      }
      if (best !== null) {
        const host = fitted[best[0]]!;
        host.l = Math.min(host.l, orphan.l); host.t = Math.min(host.t, orphan.t); host.r = Math.max(host.r, orphan.r); host.b = Math.max(host.b, orphan.b);
        drop[i] = true; changed = true;
      }
    }
    replace(regions, fitted.filter((_, i) => !drop[i]));
    if (!changed) break;
  }
}
