// docling-pdf 2.45.7 assemble.rs:2693-2811 (MIT).
import type {Region} from '../layout/types.mts';
import {isTableLike} from './overlap.mts';
import {isSkipped} from './order.mts';
const f = Math.fround;
function pairGeometric(regions: readonly Region[], label: 'picture' | 'code'): (number | null)[] {
  const pairs: (number | null)[] = regions.map(() => null), taken = regions.map(() => false);
  regions.forEach((region, pi) => {
    if (region.label !== label) return;
    let best: readonly [number, number] | null = null;
    regions.forEach((caption, ci) => {
      if (caption.label !== 'caption' || taken[ci]) return;
      const height = Math.max(Math.abs(f(caption.b - caption.t)), 1), gap = label === 'picture' ? f(caption.t - region.b) : f(region.t - caption.b);
      const overlap = Math.max(f(Math.min(region.r, caption.r) - Math.max(region.l, caption.l)), 0);
      if (gap > -height && gap < f(height * 3) && overlap > 0 && (best === null || Math.abs(gap) < best[1])) best = [ci, Math.abs(gap)];
    });
    if (best !== null) {pairs[pi] = (best as readonly [number, number])[0]; taken[pairs[pi]!] = true;}
  });
  return pairs;
}
export function pairCaptions(regions: readonly Region[]): (number | null)[] {return pairGeometric(regions, 'picture');}
export function pairCodeCaptions(regions: readonly Region[]): (number | null)[] {return pairGeometric(regions, 'code');}
export function pairTableCaptions(regions: readonly Region[], taken: boolean[]): (number | null)[] {
  const media = (label: string): boolean => isTableLike(label) || label === 'picture' || label === 'code';
  const pairs: (number | null)[] = regions.map(() => null);
  for (let ci = 0; ci < regions.length; ci++) {
    if (regions[ci]!.label !== 'caption' || taken[ci]) continue;
    let previous: number | null = null, next: number | null = null;
    for (let i = ci - 1; i >= 0; i--) if (!isSkipped(regions[i]!.label)) {previous = i; break;}
    for (let i = ci + 1; i < regions.length; i++) if (!isSkipped(regions[i]!.label)) {next = i; break;}
    const before = previous !== null && media(regions[previous]!.label), after = next !== null && media(regions[next]!.label);
    const target = before && !after ? previous : !before && after ? next : null;
    if (target !== null && isTableLike(regions[target]!.label) && pairs[target] === null) {pairs[target] = ci; taken[ci] = true;}
  }
  return pairs;
}
