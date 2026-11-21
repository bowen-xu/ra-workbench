/** Original raster/mod.rs image-only content walk and Form graphics state. */
import { keyBytes, type Content, type ObjectId, type PdfDictionary, type PdfDocument, type PdfObject, type PdfStream } from '../pdf/object-model.mts';
import { asDict, num, nums, nameIs, boolOrIntTrue, resolveObject, findResource } from './objects.mts';
import { colorSpace, type Rgb } from './colour.mts';
import { M, FRect, toByte, type Point } from './geometry.mts';
import { Rect } from './stretch.mts';

/** One image placement and its owned state at the original Do operation. */
export interface Draw { stream: ObjectId; matrix: M; clip: Rect; fill: Rgb | null }
export type FillCs = 'gray' | 'rgb' | 'other';
export interface GState {
  ctm: M;
  clip: Rect;
  textRender: bigint;
  fill: Rgb | null;
  fillCs: FillCs;
}
export interface Ctx {
  doc: PdfDocument;
  obj2dev: M;
  res: PdfDictionary | null;
  pageRes: PdfDictionary | null;
  device: Rect;
  depth: number;
}

const MAX_OPS = 500_000;
const MAX_DEPTH = 12;

/** Restore the original Rust Copy boundary for mutable Rect in q/Q and forms. */
function copyState(state: GState): GState {
  return { ctm: state.ctm, clip: state.clip.clone(), textRender: state.textRender,
    fill: state.fill === null ? null : [state.fill[0], state.fill[1], state.fill[2]], fillCs: state.fillCs };
}

/** Anything visibly changing an opaque image declines the raster path. */
function extgstateIsNeutral(doc: PdfDocument, gs: PdfDictionary): void {
  for (const [key, object] of gs) {
    const value = resolveObject(doc, object);
    let ok: boolean;
    switch (key) {
      case 'Type': case 'LW': case 'LC': case 'LJ': case 'ML': case 'D': case 'RI':
      case 'Font': case 'FL': case 'SM': case 'SA': case 'OPM': case 'TK':
        ok = true;
        break;
      case 'CA': case 'ca': ok = value !== null && num(value) === 1; break;
      case 'OP': case 'op': ok = value?.kind === 'boolean' && !value.value; break;
      case 'BM':
        if (value?.kind === 'name') ok = nameIs(value, 'Normal') || nameIs(value, 'Compatible');
        else if (value?.kind === 'array') ok = nameIs(value.value[0], 'Normal') || nameIs(value.value[0], 'Compatible');
        else ok = false;
        break;
      case 'SMask': ok = nameIs(value, 'None'); break;
      case 'AIS': ok = value?.kind === 'boolean' && !value.value; break;
      default: ok = false; break;
    }
    if (!ok) throw new Error(`ExtGState /${new TextDecoder().decode(keyBytes(key))}`);
  }
}

/** Original FindColorSpace/GetRGB subset for sc/scn (not image colour spaces). */
function fillCsOf(ctx: Ctx, name: Uint8Array): FillCs {
  const isGray = name.length === 10 && name.every((b, i) => b === 'DeviceGray'.charCodeAt(i));
  const isRgb = name.length === 9 && name.every((b, i) => b === 'DeviceRGB'.charCodeAt(i));
  if (isGray || isRgb) {
    if (findResource(ctx, 'ColorSpace', isGray ? 'DefaultGray' : 'DefaultRGB') !== null) return 'other';
    return isGray ? 'gray' : 'rgb';
  }
  const operand: PdfObject = { kind: 'name', value: name };
  if (nameIs(operand, 'DeviceCMYK') || nameIs(operand, 'Pattern')) return 'other';
  const object = findResource(ctx, 'ColorSpace', name);
  if (object === null) return 'other';
  try {
    const cs = colorSpace(ctx.doc, object, null, null);
    if (cs.kind === 'gray') return 'gray';
    if (cs.kind === 'rgb' && !cs.calRgbWithTransform) return 'rgb';
    return 'other';
  } catch { return 'other'; }
}

export class Walker {
  readonly draws: Draw[] = [];
  ops = 0;

  /** re's five path points transformed separately in f32, intersected and rounded. */
  rectClip(ctx: Ctx, ctm: M, re: readonly number[]): Rect {
    const [x, y, w, h] = [re[0]!, re[1]!, re[2]!, re[3]!];
    const right = Math.fround(x + w);
    const top = Math.fround(y + h);
    const user: Point[] = [[x, y], [right, y], [right, top], [x, top], [x, y]];
    const dev: Point[] = [];
    for (let i = 0; i < user.length; i++) {
      const [px, py] = user[i]!;
      const [ux, uy] = ctm.apply(px, py);
      const point = ctx.obj2dev.apply(ux, uy);
      dev.push(point);
      if (i > 0 && point[0] !== dev[i - 1]![0] && point[1] !== dev[i - 1]![1]) throw new Error('non-rectangular clip');
    }
    if (dev[0]![0] !== dev[3]![0] && dev[0]![1] !== dev[3]![1]) throw new Error('non-rectangular clip');
    const r = new FRect(dev[0]![0], dev[0]![1], dev[2]![0], dev[2]![1]);
    r.normalize();
    r.intersect(new FRect(0, 0, Math.fround(ctx.device.right), Math.fround(ctx.device.bottom)));
    return r.outer();
  }

  walk(ctx: Ctx, content: Uint8Array, init: GState): void {
    if (ctx.depth > MAX_DEPTH) throw new Error('form nesting');
    let decoded: Content | null;
    try {
      decoded = ctx.doc.decodeContent(content);
    } catch (cause) { throw new Error(`content: ${String(cause)}`, { cause }); }
    if (decoded === null) throw new Error('content: PDF content decoding failed');
    const stack: GState[] = [];
    let st = copyState(init);
    let pathRect: number[] | null = null;
    let pathOther = false;
    let clipPending = false;
    let compat = 0;
    for (const op of decoded.operations) {
      this.ops++;
      if (this.ops > MAX_OPS) throw new Error('content too long');
      const o = op.operator;
      const args = op.operands;
      switch (o) {
        case 'q':
          stack.push(copyState(st));
          if (stack.length > 256) throw new Error('q nesting');
          break;
        case 'Q': {
          const saved = stack.pop();
          if (saved !== undefined) st = saved;
          break;
        }
        case 'cm': {
          const v = nums(args);
          if (v === null) throw new Error('cm operands');
          const matrix = M.fromArray(v);
          if (matrix === null) throw new Error('cm matrix');
          st.ctm = matrix.then(st.ctm);
          break;
        }
        case 'gs': {
          const name = args[0];
          if (name?.kind !== 'name') throw new Error('gs operand');
          const gs = asDict(ctx.doc, findResource(ctx, 'ExtGState', name.value));
          if (gs === null) throw new Error('gs resource');
          extgstateIsNeutral(ctx.doc, gs);
          break;
        }
        case 're': {
          const v = nums(args);
          if (v === null || v.length !== 4) throw new Error('re operands');
          if (pathRect !== null || pathOther) pathOther = true;
          else pathRect = v;
          break;
        }
        case 'm': case 'l': case 'c': case 'v': case 'y': case 'h': pathOther = true; break;
        case 'W': case 'W*': clipPending = true; break;
        case 'n':
          if (clipPending) {
            if (pathRect === null || pathOther) throw new Error('non-rectangular clip');
            st.clip.intersect(this.rectClip(ctx, st.ctm, pathRect));
          }
          pathRect = null;
          pathOther = false;
          clipPending = false;
          break;
        case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'S': case 's':
          throw new Error(`painted path (${o})`);
        case 'sh': throw new Error('shading');
        case 'BI': case 'ID': case 'EI': throw new Error('inline image');
        case 'd0': case 'd1': throw new Error('type3 glyph');
        case 'BT': case 'ET': case 'Tc': case 'Tw': case 'Tz': case 'TL': case 'Tf': case 'Ts':
        case 'Td': case 'TD': case 'Tm': case 'T*': break;
        case 'Tr': st.textRender = args[0]?.kind === 'integer' ? args[0].value : 0n; break;
        case 'Tj': case 'TJ': case "'": case '"':
          if (st.textRender !== 3n) throw new Error('visible text');
          break;
        case 'g': {
          const last = args.at(-1);
          const v = last === undefined ? null : num(last);
          if (v !== null) { const b = toByte(v); st.fill = [b, b, b]; }
          st.fillCs = 'gray';
          break;
        }
        case 'rg': {
          const v = nums(args);
          if (v !== null && v.length >= 3) {
            const n = v.length;
            st.fill = [toByte(v[n - 3]!), toByte(v[n - 2]!), toByte(v[n - 1]!)];
          }
          st.fillCs = 'rgb';
          break;
        }
        case 'k': st.fill = null; st.fillCs = 'other'; break;
        case 'cs': st.fillCs = args[0]?.kind === 'name' ? fillCsOf(ctx, args[0].value) : 'other'; break;
        case 'sc': case 'scn': {
          if (args.some(a => a.kind === 'name')) st.fill = null;
          else {
            const all = args.map(num).filter(v => v !== null);
            const v = all.length > 4 ? all.slice(all.length - 4) : all;
            switch (st.fillCs) {
              case 'gray':
                if (v.length > 0) { const b = toByte(v[0]!); st.fill = [b, b, b]; }
                break;
              case 'rgb':
                if (v.length >= 3) st.fill = [toByte(v[0]!), toByte(v[1]!), toByte(v[2]!)];
                break;
              case 'other': st.fill = null; break;
            }
          }
          break;
        }
        case 'G': case 'RG': case 'K': case 'CS': case 'SC': case 'SCN': case 'w': case 'J':
        case 'j': case 'M': case 'd': case 'ri': case 'i': case 'BMC': case 'BDC': case 'EMC':
        case 'MP': case 'DP': break;
        case 'BX': compat++; break;
        case 'EX': compat = Math.max(0, compat - 1); break;
        case 'Do': {
          const name = args[0];
          if (name?.kind !== 'name') throw new Error('Do operand');
          const xobj = findResource(ctx, 'XObject', name.value);
          if (xobj === null) throw new Error('Do resource');
          if (xobj.kind !== 'reference') throw new Error('direct XObject');
          const object = ctx.doc.getObject(xobj.id);
          if (object?.kind !== 'stream') throw new Error('XObject reference');
          const stream = object.value;
          const subtype = resolveObject(ctx.doc, stream.dict.get('Subtype'));
          if (nameIs(subtype, 'Image')) {
            if (st.clip.isEmpty()) continue;
            this.draws.push({ stream: [xobj.id[0], xobj.id[1]], matrix: st.ctm.then(ctx.obj2dev),
              clip: st.clip.clone(), fill: st.fill === null ? null : [st.fill[0], st.fill[1], st.fill[2]] });
          } else if (nameIs(subtype, 'Form')) this.form(ctx, stream, st);
          else throw new Error('XObject subtype');
          break;
        }
        default:
          if (compat === 0) throw new Error(`operator ${o}`);
          break;
      }
    }
  }

  /** Original Form CTM, bbox clip, resource fallback and transparency refusal. */
  form(ctx: Ctx, stream: PdfStream, state: GState): void {
    const st = copyState(state);
    const d = stream.dict;
    const group = asDict(ctx.doc, d.get('Group'));
    if (group !== null && (boolOrIntTrue(ctx.doc, group.get('I')) || boolOrIntTrue(ctx.doc, group.get('K')))) {
      throw new Error('isolated/knockout transparency group');
    }
    if (d.has('OC')) throw new Error('optional content');
    const matrixObject = resolveObject(ctx.doc, d.get('Matrix'));
    let formMatrix: M;
    if (matrixObject?.kind === 'array') {
      const v = matrixObject.value.map(o => resolveObject(ctx.doc, o)).map(o => o === null ? null : num(o)).filter(v => v !== null);
      const matrix = M.fromArray(v);
      if (matrix === null) throw new Error('form /Matrix');
      formMatrix = matrix;
    } else formMatrix = M.ID;
    const inner: Ctx = { doc: ctx.doc, obj2dev: st.ctm.then(ctx.obj2dev),
      res: asDict(ctx.doc, d.get('Resources')) ?? ctx.res, pageRes: ctx.pageRes,
      device: ctx.device.clone(), depth: ctx.depth + 1 };
    const innerState: GState = { ...copyState(st), ctm: formMatrix };
    const bbox = resolveObject(ctx.doc, d.get('BBox'));
    if (bbox?.kind === 'array') {
      const v = bbox.value.map(o => resolveObject(ctx.doc, o)).map(o => o === null ? null : num(o)).filter(v => v !== null);
      if (v.length !== 4) throw new Error('form /BBox');
      const l = Math.min(v[0]!, v[2]!);
      const r = Math.max(v[0]!, v[2]!);
      const bottom = Math.min(v[1]!, v[3]!);
      const top = Math.max(v[1]!, v[3]!);
      const clip = this.rectClip(inner, formMatrix, [l, bottom, Math.fround(r - l), Math.fround(top - bottom)]);
      innerState.clip.intersect(clip);
    }
    if (innerState.clip.isEmpty()) return;
    let content: Uint8Array | null;
    try { content = ctx.doc.decompressStream(stream); }
    catch (cause) { throw new Error(`form content: ${String(cause)}`, { cause }); }
    if (content === null) throw new Error('form content: stream decompression failed');
    this.walk(inner, content, innerState);
  }
}
