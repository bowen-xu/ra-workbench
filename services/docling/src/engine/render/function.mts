/** Original PDF functions 0/2/3/4 and array/identity, render/function.rs (MIT). */
import type {Key, PdfDictionary, PdfDocument, PdfObject} from './objects.mts';
import {deref, get, getInt, num, nums} from './objects.mts';
import {clampDomain, evalSampled} from './function/sampled.mts';
import {execPostscript, parsePostscript, type PsOp} from './function/postscript.mts';
export type {PsOp} from './function/postscript.mts';
type Shape = {kind: 'Identity'} | {kind: 'Array'; functions: Function[]}
  | {kind: 'Exponential'; domain: number[]; c0: number[]; c1: number[]; n: number}
  | {kind: 'Stitching'; domain: number[]; functions: Function[]; bounds: number[]; encode: number[]}
  | {kind: 'Sampled'; domain: number[]; range: number[]; size: number[]; bps: number; encode: number[]; decode: number[]; samples: Uint8Array; count: number}
  | {kind: 'PostScript'; domain: number[]; range: number[]; program: PsOp[]};
export class Function {
  static readonly Identity = new Function({kind: 'Identity'});
  constructor(readonly value: Shape) {}
  static parse(document: PdfDocument, object: PdfObject): Function | null {return this.parseDepth(document, object, 0);}
  private static parseDepth(document: PdfDocument, object: PdfObject, depth: number): Function | null {
    if (depth > 8) return null;
    const value = deref(document, object);
    if (value.kind === 'array') {const functions = value.value.flatMap(entry => {const function_ = this.parseDepth(document, entry, depth + 1); return function_ === null ? [] : [function_];}); return functions.length === 0 ? null : new Function({kind: 'Array', functions});}
    const dictionary = value.kind === 'dictionary' ? value.value : value.kind === 'stream' ? value.value.dict : null;
    if (dictionary === null) return null;
    const stream = value.kind === 'stream' ? value.value : null;
    const read = (key: string): PdfObject | null => get(document, dictionary, key);
    const numbers = (key: string): number[] | null => {const object = read(key); return object === null ? null : nums(document, object);};
    const kind = getInt(document, dictionary, 'FunctionType'), domain = numbers('Domain') ?? [0, 1];
    switch (kind) {
      case 0n: {
        if (stream === null) return null;
        const samples = document.decompressStream(stream), sizes = numbers('Size'), bits = getInt(document, dictionary, 'BitsPerSample'), range = numbers('Range');
        if (samples === null || sizes === null || bits === null || range === null) return null;
        const bps = Number(BigInt.asUintN(32, bits)); if (![1, 2, 4, 8, 12, 16, 24, 32].includes(bps)) return null;
        const size = sizes.map(value => Number.isNaN(value) ? 1 : Math.max(1, Math.trunc(value))), count = Math.floor(range.length / 2);
        let encode = numbers('Encode') ?? [], decode = numbers('Decode') ?? [];
        if (encode.length < 2 * size.length) encode = size.flatMap(value => [0, Math.max(value - 1, 0)]);
        if (decode.length < 2 * count) decode = [...range];
        return new Function({kind: 'Sampled', domain, range, size, bps, encode, decode, samples, count});
      }
      case 2n: {const c0 = numbers('C0') ?? [0], c1 = numbers('C1') ?? [1], raw = read('N'), n = raw === null ? 1 : num(raw) ?? 1; return new Function({kind: 'Exponential', domain, c0, c1, n});}
      case 3n: {
        const functions = read('Functions'); if (functions?.kind !== 'array') return null;
        return new Function({kind: 'Stitching', domain, functions: functions.value.map(entry => this.parseDepth(document, entry, depth + 1) ?? this.Identity), bounds: numbers('Bounds') ?? [], encode: numbers('Encode') ?? []});
      }
      case 4n: {if (stream === null) return null; const bytes = document.decompressStream(stream), program = bytes === null ? null : parsePostscript(bytes); return program === null ? null : new Function({kind: 'PostScript', domain, range: numbers('Range') ?? [], program});}
      default: return null;
    }
  }
  eval(inputs: readonly number[]): number[] {
    const value = this.value;
    switch (value.kind) {
      case 'Identity': return [...inputs];
      case 'Array': return value.functions.flatMap(function_ => function_.eval(inputs).slice(0, 1));
      case 'Exponential': {const x = clampDomain(inputs[0] ?? 0, value.domain, 0), t = value.n === 1 ? x : Math.abs(x) ** value.n * Math.sign(x); return value.c0.map((a, index) => a + t * ((value.c1[index] ?? 1) - a));}
      case 'Stitching': {
        const x = clampDomain(inputs[0] ?? 0, value.domain, 0), count = value.functions.length; if (count === 0) return [0];
        let index = 0; while (index < value.bounds.length && index + 1 < count && x >= value.bounds[index]!) index++;
        const lo = index === 0 ? value.domain[0]! : value.bounds[index - 1]!, hi = index >= value.bounds.length ? value.domain[1] ?? 1 : value.bounds[index]!;
        const first = value.encode[index * 2] ?? 0, second = value.encode[index * 2 + 1] ?? 1, position = hi > lo ? first + (x - lo) / (hi - lo) * (second - first) : first;
        return value.functions[index]!.eval([position]);
      }
      case 'Sampled': return evalSampled(inputs, value.domain, value.range, value.size, value.bps, value.encode, value.decode, value.samples, value.count);
      case 'PostScript': {
        const stack = inputs.map((input, index) => clampDomain(input, value.domain, index)); execPostscript(value.program, 0, value.program.length, stack, 0);
        const count = Math.floor(value.range.length / 2); if (count === 0) return stack;
        const output = stack.slice(Math.max(0, stack.length - count)); while (output.length < count) output.unshift(0);
        return output.map((number, index) => {const lo = value.range[index * 2]!, hi = value.range[index * 2 + 1]!; return Math.min(Math.max(lo, hi), Math.max(Math.min(lo, hi), number));});
      }
    }
  }
}
export function evalN(function_: Function, input: number, count: number): number[] {const values = function_.eval([input]); values.length = Math.min(values.length, count); while (values.length < count) values.push(0); return values;}
export function functionOf(document: PdfDocument, dictionary: PdfDictionary, key: Key): Function | null {const raw = dictionary.get(typeof key === 'string' ? key : Buffer.from(key).toString('latin1')); return raw === undefined ? null : Function.parse(document, raw);}
