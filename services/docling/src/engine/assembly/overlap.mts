// Adapted from docling-pdf 2.45.7 assemble.rs:15-603,726-752 (MIT).
// Original bucket separation, union-find preference rules and label order.
import type {Region} from '../layout/types.mts';
const f = Math.fround, EPSILON = 2 ** -23;
export function area(l: number, t: number, r: number, b: number): number {
  return f(Math.max(f(r - l), 0) * Math.max(f(b - t), 0));
}
export function inter(a: Region, l: number, t: number, r: number, b: number): number {
  return area(Math.max(a.l, l), Math.max(a.t, t), Math.min(a.r, r), Math.min(a.b, b));
}
export function isWrapper(label: string): boolean {return ['table', 'document_index', 'form', 'key_value_region'].includes(label);}
export function isTableLike(label: string): boolean {return label === 'table' || label === 'document_index';}
function totalCompare(a: number, b: number): number {
  const bytes = new DataView(new ArrayBuffer(4));
  const key = (value: number): number => {bytes.setFloat32(0, value); const bits = bytes.getInt32(0); return bits ^ (bits < 0 ? 0x7fffffff : 0);};
  const left = key(a), right = key(b); return left < right ? -1 : left > right ? 1 : 0;
}
function semanticRegularRank(label: string): number {
  return label === 'title' || label === 'section_header' ? 1 : 0;
}
function regularCompare(a: Region, b: Region): number {
  // Layout runtimes can move a coincident heading/text score by a few
  // hundredths. Preserve the richer heading semantics inside that jitter
  // band, while retaining score order for materially different detections.
  const scoreDelta = Math.abs(f(a.score - b.score));
  if (scoreDelta <= f(0.05)) {
    const semantic = semanticRegularRank(b.label) - semanticRegularRank(a.label);
    if (semantic !== 0) return semantic;
  }
  return totalCompare(b.score, a.score);
}
export function greedy(regions: readonly Region[]): Region[] {
  const sorted = regions.map(region => ({...region})).sort(regularCompare);
  const kept: Region[] = [];
  for (const region of sorted) {
    const ownArea = Math.max(area(region.l, region.t, region.r, region.b), 1);
    if (!kept.some(other => {
      const intersection = inter(region, other.l, other.t, other.r, other.b);
      const otherArea = Math.max(area(other.l, other.t, other.r, other.b), 1);
      return f(intersection / ownArea) > f(0.7) || f(intersection / f(f(ownArea + otherArea) - intersection)) > f(0.5);
    })) kept.push(region);
  }
  return kept;
}
function groupsFor(regions: readonly Region[], indices: readonly number[]): number[][] {
  const parent = indices.map((_, i) => i);
  const find = (index: number): number => {
    let root = index; while (parent[root] !== root) root = parent[root]!;
    while (parent[index] !== root) {const next = parent[index]!; parent[index] = root; index = next;}
    return root;
  };
  for (let a = 0; a < indices.length; a++) for (let b = a + 1; b < indices.length; b++) {
    const left = regions[indices[a]!]!, right = regions[indices[b]!]!;
    const intersection = inter(left, right.l, right.t, right.r, right.b);
    const aa = Math.max(area(left.l, left.t, left.r, left.b), EPSILON), ba = Math.max(area(right.l, right.t, right.r, right.b), EPSILON);
    if (f(intersection / Math.max(f(f(aa + ba) - intersection), EPSILON)) > f(0.8)
      || f(intersection / aa) > f(0.8) || f(intersection / ba) > f(0.8)) {
      const pa = find(a), pb = find(b); if (pa !== pb) parent[pa] = pb;
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < indices.length; i++) {const root = find(i); const group = groups.get(root) ?? []; group.push(i); groups.set(root, group);}
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([, group]) => group);
}
export function removeOverlappingSpecials(regions: Region[], inBucket: (label: string) => boolean, areaThreshold: number, confThreshold: number): void {
  const indices = regions.flatMap((region, i) => inBucket(region.label) ? [i] : []);
  if (indices.length < 2) return;
  const drop = regions.map(() => false);
  const areaOf = (i: number): number => {const r = regions[indices[i]!]!; return Math.max(area(r.l, r.t, r.r, r.b), EPSILON);};
  for (const group of groupsFor(regions, indices)) {
    if (group.length < 2) continue;
    let best: number | null = null;
    for (const candidate of group) {
      const passes = group.every(other => candidate === other || !(f(areaOf(candidate) / areaOf(other)) <= f(areaThreshold)
        && f(regions[indices[other]!]!.score - regions[indices[candidate]!]!.score) > f(confThreshold)));
      if (passes && (best === null || areaOf(candidate) > areaOf(best)
        && f(regions[indices[best]!]!.score - regions[indices[candidate]!]!.score) <= f(confThreshold))) best = candidate;
    }
    const keep = best ?? group.reduce((a, b) => totalCompare(regions[indices[a]!]!.score, regions[indices[b]!]!.score) <= 0 ? b : a);
    for (const i of group) if (i !== keep) drop[indices[i]!] = true;
  }
  const kept = regions.filter((_, index) => !drop[index]); regions.splice(0, regions.length, ...kept);
}
export function dedupPictures(regions: Region[]): void {removeOverlappingSpecials(regions, label => label === 'picture', 2, 0.3);}
export function mergeOverlappingRegulars(regions: Region[]): void {
  const indices = regions.flatMap((region, i) => region.label !== 'picture' && !isWrapper(region.label) ? [i] : []);
  if (indices.length < 2) return;
  const drop = regions.map(() => false), unions: [number, [number, number, number, number]][] = [];
  const areaOf = (i: number): number => {const r = regions[indices[i]!]!; return Math.max(area(r.l, r.t, r.r, r.b), EPSILON);};
  const prefer = (candidate: number, other: number): boolean => {
    const c = regions[indices[candidate]!]!, o = regions[indices[other]!]!, ratio = f(areaOf(candidate) / areaOf(other));
    if (c.label === 'list_item' && o.label === 'text' && Math.abs(f(1 - ratio)) < f(0.2)) return true;
    if (c.label === 'code' && f(inter(o, c.l, c.t, c.r, c.b) / areaOf(other)) > f(0.8)) return true;
    return !(ratio <= f(1.3) && f(o.score - c.score) > f(0.05));
  };
  for (const group of groupsFor(regions, indices)) {
    if (group.length < 2) continue;
    let best: number | null = null;
    for (const candidate of group) if (group.every(other => other === candidate || prefer(candidate, other))) {
      if (best === null || areaOf(candidate) > areaOf(best) && f(regions[indices[best]!]!.score - regions[indices[candidate]!]!.score) <= f(0.05)) best = candidate;
    }
    const keep = best ?? group.reduce((a, b) => totalCompare(regions[indices[a]!]!.score, regions[indices[b]!]!.score) <= 0 ? b : a);
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const i of group) {const r = regions[indices[i]!]!; box[0] = Math.min(box[0], r.l); box[1] = Math.min(box[1], r.t); box[2] = Math.max(box[2], r.r); box[3] = Math.max(box[3], r.b); if (i !== keep) drop[indices[i]!] = true;}
    unions.push([indices[keep]!, box]);
  }
  for (const [index, [l, t, r, b]] of unions) Object.assign(regions[index]!, {l, t, r, b});
  const kept = regions.filter((_, i) => !drop[i]); regions.splice(0, regions.length, ...kept);
}
export function iou(a: Region, b: Region): number {
  const intersection = inter(a, b.l, b.t, b.r, b.b), union = f(f(area(a.l, a.t, a.r, a.b) + area(b.l, b.t, b.r, b.b)) - intersection);
  return union > 0 ? f(intersection / union) : 0;
}
export function coincidentLosers(regions: readonly Region[], losers: readonly number[], winners: readonly number[]): number[] {
  return losers.filter(loser => winners.some(winner => iou(regions[loser]!, regions[winner]!) > f(0.8)
    && f(regions[loser]!.score - regions[winner]!.score) < f(0.1)));
}
export function handleCrossTypeOverlaps(regions: readonly Region[]): Region[] {
  const by = (pred: (label: string) => boolean): number[] => regions.flatMap((region, index) => pred(region.label) ? [index] : []);
  const tables = by(label => label === 'table'), indices = by(label => label === 'document_index'), pictures = by(label => label === 'picture');
  const containers = by(label => label === 'form' || label === 'key_value_region'), drop = new Set<number>();
  for (const i of coincidentLosers(regions, tables, indices)) drop.add(i);
  const tableLike = [...tables, ...indices];
  for (const i of coincidentLosers(regions, pictures, tableLike)) drop.add(i);
  const structured = [...tableLike, ...pictures].filter(index => !drop.has(index));
  for (const i of coincidentLosers(regions, containers, structured)) drop.add(i);
  return regions.filter((_, index) => !drop.has(index)).map(region => ({...region}));
}
export function dedupNestedCode(regions: Region[]): void {
  const drop = regions.map(() => false);
  for (let i = 0; i < regions.length; i++) {
    const a = regions[i]!; if (a.label !== 'code') continue;
    const aa = Math.max(area(a.l, a.t, a.r, a.b), 1);
    for (let j = 0; j < regions.length; j++) {
      const b = regions[j]!; if (i === j || drop[j] || b.label !== 'code') continue;
      const ba = Math.max(area(b.l, b.t, b.r, b.b), 1);
      if (ba > aa && f(inter(a, b.l, b.t, b.r, b.b) / aa) > f(0.7)) {drop[i] = true; break;}
    }
  }
  const kept = regions.filter((_, i) => !drop[i]); regions.splice(0, regions.length, ...kept);
}
export function resolve(input: readonly Region[]): Region[] {
  const regions = handleCrossTypeOverlaps(input);
  const pictures = greedy(regions.filter(region => region.label === 'picture'));
  const tables = greedy(regions.filter(region => isTableLike(region.label)));
  removeOverlappingSpecials(tables, () => true, 2, 0.2);
  const containers = greedy(regions.filter(region => region.label === 'form' || region.label === 'key_value_region'));
  const kept = greedy(regions.filter(region => region.label !== 'picture' && !isWrapper(region.label)));
  dedupNestedCode(kept);
  return [...kept, ...pictures, ...tables, ...containers];
}
export function reclaimHeadingBodyFooters(regions: Region[], pageWidth: number): void {
  const overlapX = (a: Region, b: Region): boolean => f(Math.min(a.r, b.r) - Math.max(a.l, b.l)) > 0;
  for (let fi = 0; fi < regions.length; fi++) {
    const footer = {...regions[fi]!}; if (footer.label !== 'page_footer' || f(footer.r - footer.l) < f(f(0.4) * pageWidth)) continue;
    const height = Math.max(f(footer.b - footer.t), 1);
    const headings = regions.flatMap((heading, index) => index !== fi && heading.label === 'section_header'
      && heading.b <= f(footer.t + f(f(0.5) * height)) && overlapX(heading, footer) ? [index] : []);
    headings.sort((a, b) => totalCompare(regions[b]!.b, regions[a]!.b));
    const hi = headings[0]; if (hi === undefined) continue;
    const heading = {...regions[hi]!}; if (f(footer.t - heading.b) > f(f(2.5) * height)) continue;
    const body = regions.some((region, j) => j !== fi && j !== hi && !['page_footer', 'page_header'].includes(region.label)
      && region.t >= f(heading.b - f(f(0.5) * height)) && (overlapX(region, heading) || overlapX(region, footer)));
    if (!body) regions[fi]!.label = 'text';
  }
}
export function dropContainedRegulars(regions: Region[]): void {
  const specials = regions.filter(region => isTableLike(region.label));
  if (specials.length === 0) return;
  const kept = regions.filter(region => region.label === 'picture' || isWrapper(region.label)
    || !specials.some(special => f(inter(region, special.l, special.t, special.r, special.b) / Math.max(area(region.l, region.t, region.r, region.b), 1)) > f(0.8)));
  regions.splice(0, regions.length, ...kept);
}
export function claimsCells(region: Region): boolean {
  return !['picture', 'table', 'document_index', 'form', 'key_value_region'].includes(region.label);
}
export function pictureParents(regions: readonly Region[]): (number | null)[] {
  return regions.map(region => {
    if (!claimsCells(region)) return null;
    const aa = Math.max(area(region.l, region.t, region.r, region.b), 1);
    const parents = regions.flatMap((picture, i) => picture.label === 'picture' && f(inter(region, picture.l, picture.t, picture.r, picture.b) / aa) > f(0.8) ? [i] : []);
    parents.sort((a, b) => {const x = regions[a]!, y = regions[b]!; return totalCompare(area(x.l, x.t, x.r, x.b), area(y.l, y.t, y.r, y.b));});
    return parents[0] ?? null;
  });
}
