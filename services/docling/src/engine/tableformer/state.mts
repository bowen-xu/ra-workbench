/** Original owned encode/cache records and finite Node Tensor extraction. */
import type {Tensor} from 'onnxruntime-node';
export type DecoderStyle = 'Legacy' | 'KvStacked' | 'KvHoisted';
export const N_LAYERS = 6, KV_HEADS = 8, KV_HEAD_DIM = 64;
export interface DecodeCache {a: Tensor | null; b: Tensor | null;}
export type EmptyCache = readonly [Tensor, Tensor | null];
export interface EncodeOut {ck: Tensor | null; cv: Tensor | null; eo: Tensor; perLayer: [string, Tensor][];}
export function take(values: Map<string, Tensor>, name: string, detail: string): Tensor {
  const value = values.get(name);
  if (value === undefined) throw new Error(detail);
  values.delete(name); return value;
}
export function floatData(value: Tensor | undefined, name: string): Float32Array {
  if (value === undefined || value.type !== 'float32' || !(value.data instanceof Float32Array)) throw new Error(`tableformer: ${name}: expected f32 tensor`);
  return value.data;
}
export function disposeValues(values: Iterable<Tensor>): void {for (const value of new Set(values)) value.dispose();}
export function disposeEncode(value: EncodeOut): void {disposeValues([value.eo, ...value.perLayer.map(([, tensor]) => tensor), ...[value.ck, value.cv].filter(tensor => tensor !== null)]);}
export function disposeCache(value: DecodeCache): void {disposeValues([value.a, value.b].filter(tensor => tensor !== null)); value.a = null; value.b = null;}
export function disposeEmpty(value: EmptyCache): void {disposeValues(value[1] === null ? [value[0]] : [value[0], value[1]]);}
