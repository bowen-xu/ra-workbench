// docling-pdf 2.45.7 assemble.rs:1134-1318 (MIT).
import {orderPage} from '../../reading-order.mts';
import type {Region} from '../layout/types.mts';
import type {TextCell} from '../pdfium-backend/page.mts';
import {area, claimsCells, inter} from './overlap.mts';
import {assignCells, trimText} from './text.mts';
const f = Math.fround;
export function isSkipped(label: string): boolean {return ['page_header', 'page_footer', 'form', 'key_value_region'].includes(label);}
export function orderRegions<T>(items: T[], cids: readonly number[], pageWidth: number, pageHeight: number, region: (item: T) => Region): void {
  const regions = items.map(region);
  const order = orderPage(regions.map(r => [r.l, r.t, r.r, r.b]), cids,
    regions.map(r => r.label === 'page_header'), regions.map(r => r.label === 'page_footer'), pageWidth, pageHeight);
  const sorted = order.map(index => items[index]!); items.splice(0, items.length, ...sorted);
}
export function orderWithContainers<T>(items: T[], cids: readonly number[], width: number, height: number, region: (item: T) => Region): void {
  const container = (r: Region): boolean => r.label === 'form' || r.label === 'key_value_region';
  const containers = items.flatMap((item, i) => container(region(item)) ? [i] : []);
  if (containers.length === 0) {orderRegions(items, cids, width, height, region); return;}
  const parent: (number | null)[] = items.map(() => null);
  for (let i = 0; i < items.length; i++) {
    const r = region(items[i]!); if (container(r)) continue;
    const ownArea = Math.max(area(r.l, r.t, r.r, r.b), 1);
    let best: readonly [number, number, number] | null = null;
    for (const c of containers) {
      const candidate = region(items[c]!);
      if (f(inter(r, candidate.l, candidate.t, candidate.r, candidate.b) / ownArea) > f(0.8)) {
        const size = area(candidate.l, candidate.t, candidate.r, candidate.b), score = -candidate.score;
        if (best === null || size < best[1] || size === best[1] && score < best[2]) best = [c, size, score];
      }
    }
    parent[i] = best?.[0] ?? null;
  }
  const top: {index: number; region: Region}[] = [];
  for (let i = 0; i < items.length; i++) {
    if (parent[i] !== null) continue;
    const r = {...region(items[i]!)};
    if (container(r)) {
      const children = items.flatMap((item, index) => parent[index] === i ? [region(item)] : []);
      if (children.length !== 0) {
        r.l = children.reduce((value, child) => Math.min(value, child.l), Infinity);
        r.t = children.reduce((value, child) => Math.min(value, child.t), Infinity);
        r.r = children.reduce((value, child) => Math.max(value, child.r), -Infinity);
        r.b = children.reduce((value, child) => Math.max(value, child.b), -Infinity);
      }
    }
    top.push({index: i, region: r});
  }
  orderRegions(top, top.map(item => cids[item.index]!), width, height, item => item.region);
  const result: T[] = [];
  for (const {index} of top) {
    if (container(region(items[index]!))) {
      const indices = items.flatMap((_, child) => parent[child] === index ? [child] : []), children = indices.map(child => items[child]!);
      orderRegions(children, indices.map(child => cids[child]!), width, height, region);
      result.push(items[index]!, ...children);
    } else result.push(items[index]!);
  }
  items.splice(0, items.length, ...result);
}
export function clusterCids(regions: readonly Region[], cells: readonly TextCell[]): number[] {
  const owned = assignCells(regions, cells);
  const first = regions.map((r, i) => {
    if (claimsCells(r)) return owned[i]!.reduce((value, cell) => Math.min(value, cell), Infinity);
    let smallest = Infinity;
    cells.forEach((cell, ci) => {if (trimText(cell.text) !== ''
      && f(inter(r, cell.l, cell.t, cell.r, cell.b) / Math.max(area(cell.l, cell.t, cell.r, cell.b), 1)) > f(0.8)) smallest = Math.min(smallest, ci);});
    regions.forEach((child, j) => {
      if (i !== j && claimsCells(child) && f(inter(r, child.l, child.t, child.r, child.b) / Math.max(area(child.l, child.t, child.r, child.b), 1)) > f(0.8)) {
        for (const cell of owned[j]!) smallest = Math.min(smallest, cell);
      }
    });
    return smallest;
  });
  const bySource = regions.map((_, i) => i).sort((a, b) => (first[a]! < first[b]! ? -1 : first[a]! > first[b]! ? 1 : 0)
    || regions[a]!.t - regions[b]!.t || regions[a]!.l - regions[b]!.l);
  const cids = regions.map(() => 0); bySource.forEach((index, rank) => {cids[index] = rank;}); return cids;
}
