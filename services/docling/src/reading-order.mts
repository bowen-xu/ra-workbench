// Adapted from docling-pdf 2.45.7 reading_order.rs (MIT); see THIRD_PARTY_NOTICES.
import type { Box } from "./pdfium-source.mts";
const EPS = 1e-3;
interface BottomBox { l: number; r: number; t: number; b: number }
function horizontal(a: BottomBox, b: BottomBox): boolean { return !(a.r <= b.l || b.r <= a.l); }
function above(a: BottomBox, b: BottomBox): boolean { return a.b + EPS > b.t; }
function before(a: BottomBox, b: BottomBox): boolean { return horizontal(a, b) ? a.b > b.b : a.l < b.l; }
/** Preserve the original Python-style stable insertion order for its fuzzy comparator. */
export function pythonSort(values: number[], less: (a: number, b: number) => boolean): void {
  if (values.length < 2) return;
  let run = 1;
  if (less(values[1]!, values[0]!)) {
    while (run + 1 < values.length && less(values[run + 1]!, values[run]!)) run++;
    values.splice(0, run + 1, ...values.slice(0, run + 1).reverse());
  } else while (run + 1 < values.length && !less(values[run + 1]!, values[run]!)) run++;
  for (let i = run + 1; i < values.length; i++) {
    const pivot = values[i]!;
    let low = 0, high = i;
    while (low < high) { const middle = Math.floor((low + high) / 2); if (less(pivot, values[middle]!)) high = middle; else low = middle + 1; }
    values.splice(i, 1); values.splice(low, 0, pivot);
  }
}
function adjacency(elems: BottomBox[], right: Array<number | undefined>, left: Array<number | undefined>): [number[][], number[][]] {
  const up = elems.map((): number[] => []), down = elems.map((): number[] => []);
  for (let j = 0; j < elems.length; j++) {
    const previous = left[j];
    if (previous !== undefined) { if (!down[previous]!.includes(j)) down[previous]!.push(j); if (!up[j]!.includes(previous)) up[j]!.push(previous); }
    for (let i = 0; i < elems.length; i++) {
      if (i === j || !above(elems[i]!, elems[j]!) || !horizontal(elems[i]!, elems[j]!)) continue;
      if (elems.some((element, k) => k !== i && k !== j && (horizontal(elems[i]!, element) || horizontal(elems[j]!, element)) && above(elems[i]!, element) && above(element, elems[j]!))) continue;
      let k = i;
      while (right[k] !== undefined) k = right[k]!;
      down[k]!.push(j); up[j]!.push(k);
    }
  }
  return [up, down];
}
function predict(boxes: BottomBox[], cids: number[], pageWidth: number): number[] {
  const right: Array<number | undefined> = boxes.map(() => undefined), left = [...right];
  for (let i = 0; i < boxes.length; i++) for (let j = 0; j < boxes.length; j++) {
    const a = boxes[i]!, b = boxes[j]!;
    if (cids[i]! + 1 === cids[j] && a.r + EPS < b.l && a.t > b.b && b.t > a.b &&
        (Math.min(a.t, b.t) - Math.max(a.b, b.b)) / (Math.max(a.t, b.t) - Math.min(a.b, b.b)) > 0.8) { right[i] = j; left[j] = i; }
  }
  const [up0, down0] = adjacency(boxes, right, left);
  const dilated = boxes.map((box, i) => {
    let l = box.l, r = box.r, skip = false;
    for (const index of [up0[i]![0], down0[i]![0]]) {
      if (index === undefined || skip) continue;
      const nextL = Math.min(l, boxes[index]!.l), nextR = Math.max(r, boxes[index]!.r);
      if (l - nextL > 0.15 * pageWidth || nextR - r > 0.15 * pageWidth) skip = true;
      else { l = nextL; r = nextR; }
    }
    return skip ? { ...box } : { ...box, l, r };
  });
  const [up, down] = adjacency(dilated, right, left);
  const heads = boxes.flatMap((_, i) => up[i]!.length === 0 ? [i] : []);
  const compare = (a: number, b: number) => before(boxes[a]!, boxes[b]!);
  pythonSort(heads, compare); down.forEach((children) => pythonSort(children, compare));
  const visited = boxes.map(() => false), order: number[] = [];
  function top(index: number): number {
    const path = new Set<number>();
    while (!path.has(index)) { path.add(index); const next = up[index]!.find((item) => !visited[item]); if (next === undefined) break; index = next; }
    return index;
  }
  for (const head of heads) {
    if (visited[head]) continue;
    order.push(head); visited[head] = true;
    const stack = [{ node: head, offset: 0 }];
    while (stack.length) {
      const frame = stack.at(-1)!;
      let found = false;
      while (frame.offset < down[frame.node]!.length) {
        const candidate = top(down[frame.node]![frame.offset++]!);
        if (visited[candidate]) continue;
        order.push(candidate); visited[candidate] = true; stack.push({ node: candidate, offset: 0 }); found = true; break;
      }
      if (!found) stack.pop();
    }
  }
  const remaining = boxes.flatMap((_, i) => visited[i] ? [] : [i]); pythonSort(remaining, compare);
  return [...order, ...remaining];
}
export function orderPage(boxes: readonly Box[], cids: readonly number[], headers: readonly boolean[], footers: readonly boolean[], pageWidth: number, pageHeight: number): number[] {
  const groups: number[][] = [[], [], []];
  boxes.forEach((_, i) => groups[headers[i] ? 0 : footers[i] ? 2 : 1]!.push(i));
  return groups.flatMap((indices) => predict(indices.map((i) => ({ l: boxes[i]![0], r: boxes[i]![2], t: pageHeight - boxes[i]![1], b: pageHeight - boxes[i]![3] })), indices.map((i) => cids[i]!), pageWidth).map((i) => indices[i]!));
}
export function predictMerges(boxes: readonly Box[], texts: readonly string[], isText: readonly boolean[], skip: readonly boolean[]): number[][] {
  const merges = boxes.map((): number[] => []);
  let current = -1;
  for (let i = 0; i < boxes.length; i++) {
    if (i <= current || !isText[i]) continue;
    let tail = i;
    for (;;) {
      let next = tail + 1;
      while (next < boxes.length && skip[next]) next++;
      if (next >= boxes.length || !isText[next] || !(boxes[i]![2] + EPS < boxes[next]![0]) ||
          !/^.+[a-z,\-\u00ad]$/s.test(texts[tail]!.trimEnd()) || !/^[a-zA-ZÀ-ɏ].+/s.test(texts[next]!.trimStart())) break;
      merges[i]!.push(next); current = next; tail = next;
    }
  }
  return merges;
}
