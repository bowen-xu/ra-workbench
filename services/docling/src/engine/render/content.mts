/** Complete original render/content.rs interpreter (MIT © 2026 Artem Kustikov).
 * Retains original tiny-skia/font producers; binding/type repair is separate. */
import * as sk from 'tiny-skia';
import type {ObjectId, PdfDictionary, PdfDocument, PdfObject, PdfStream} from '../pdf/object-model.mts';
import {asDict, asStream, deref, get, getBool, getDict, getInt, getName, getNum, name, num, nums, resource} from './objects.mts';
import {ColorSpace, toU8} from './color.mts';
import type {LoadedFont, Type3} from './font/index.mts';
import {Function} from './function.mts';
import {Box2, Mat} from './geom.mts';
import * as image from './image.mts';
import {prepare, inlineIndex} from './prepass.mts';
import {GState, PathState, Shared} from './content/state.mts';
import {BitReader, MAX_DEPTH, MAX_OPS, devicePathIsRect, mean3, mean4, pathHash, sampleStops, shapeMask, type Pair, type Patch, type Rgb, type Triangle, type Vertex} from './content/helpers.mts';
import {timed} from '../timing.mts';
import {debugLog} from '../env.mts';
import {min, max} from '../tf-match/f64.mts';
export {Shared} from './content/state.mts';
const f = Math.fround;
const spelling = (bytes: Uint8Array | null): string | null => bytes === null ? null : Buffer.from(bytes).toString('latin1');
const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));
const i64 = (value: number): bigint => Number.isNaN(value) ? 0n : value <= -9223372036854775808 ? -0x8000_0000_0000_0000n : value >= 9223372036854775807 ? 0x7fff_ffff_ffff_ffffn : BigInt(Math.trunc(value));
const u32 = (value: number): number => Number.isNaN(value) || value < 0 ? 0 : value >= 0xffff_ffff ? 0xffff_ffff : Math.trunc(value);
const round = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));

export class Interp {
  private readonly images = new Map<string, image.DecodedImage>();
  private readonly rectMasks = new Map<string, sk.Mask>();
  private readonly shapeMasks = new Map<string, sk.Mask>();
  private readonly maskIdentities = new WeakMap<sk.Mask, number>(); private nextMaskIdentity = 1;
  private ops = 0; private warnedNoFace = false; private type3Depth = 0; private base = Mat.IDENTITY;
  private constructor(private readonly doc: PdfDocument, private readonly canvas: sk.Pixmap, private readonly device: Box2, private readonly shared: Shared, private readonly bitmapHint: number) {}
  static new(document: PdfDocument, width: number, height: number, shared: Shared, bitmapHint: number): Interp | null {
    const canvas = sk.Pixmap.new(width, height); if (canvas === null) return null;
    canvas.fill(sk.Color.WHITE); return new Interp(document, canvas, Box2.new(0, 0, width, height), shared, bitmapHint);
  }
  intoCanvas(): sk.Pixmap {return this.canvas;}
  private initialState(matrix: Mat): GState {return new GState(matrix, this.device);}
  runPage(content: Uint8Array, resources: PdfDictionary | null, base: Mat): void {this.base = base; this.run(content, resources, this.initialState(base), 0);}
  runWidgets(page: PdfDictionary, base: Mat): void {
    const document = this.doc, annotations = get(document, page, 'Annots'); if (annotations?.kind !== 'array') return;
    for (const annotation of annotations.value) {
      const dictionary = asDict(document, annotation); if (dictionary === null || spelling(getName(document, dictionary, 'Subtype')) !== 'Widget') continue;
      const flags = getInt(document, dictionary, 'F') ?? 0n; if ((flags & 2n) !== 0n || (flags & 32n) !== 0n) continue;
      const rectangle = get(document, dictionary, 'Rect'), rect = rectangle === null ? null : nums(document, rectangle); if (rect?.length !== 4) continue;
      const appearance = getDict(document, dictionary, 'AP'), normal = appearance === null ? null : get(document, appearance, 'N'); if (normal === null) continue;
      let stream: PdfStream | null = null;
      if (normal.kind === 'stream') stream = normal.value;
      else if (normal.kind === 'dictionary') {
        const state = spelling(getName(document, dictionary, 'AS'));
        const selected = state !== null ? normal.value.get(state) : normal.value.size === 1 ? [...normal.value.values()][0] : undefined;
        stream = selected === undefined ? null : asStream(document, selected);
      }
      if (stream === null) continue;
      const bboxValue = get(document, stream.dict, 'BBox'), bbox = bboxValue === null ? null : nums(document, bboxValue);
      const matrixValue = get(document, stream.dict, 'Matrix'), matrixValues = matrixValue === null ? null : nums(document, matrixValue), matrix = matrixValues === null ? Mat.IDENTITY : Mat.fromSlice(matrixValues) ?? Mat.IDENTITY;
      const x0 = min(rect[0]!, rect[2]!), y0 = min(rect[1]!, rect[3]!), x1 = max(rect[0]!, rect[2]!), y1 = max(rect[1]!, rect[3]!);
      let transform = Mat.IDENTITY;
      if (bbox?.length === 4) {const box = Box2.new(bbox[0]!, bbox[1]!, bbox[2]!, bbox[3]!).transformed(matrix), sx = box.width() > 1e-9 ? (x1 - x0) / box.width() : 1, sy = box.height() > 1e-9 ? (y1 - y0) / box.height() : 1; transform = Mat.new(sx, 0, 0, sy, x0 - box.x0 * sx, y0 - box.y0 * sy);}
      const state = this.initialState(transform.then(base)); state.clipBox = this.device; this.drawForm(stream, state, null, 1);
    }
  }

  private run(content: Uint8Array, resources: PdfDictionary | null, initial: GState, depth: number): void {
    if (depth > MAX_DEPTH) return;
    const prepared = prepare(content, this.doc, resources), decoded = this.doc.decodeContent(prepared.content); if (decoded === null) return;
    const inline = prepared.inline, document = this.doc, stack: GState[] = [];
    let state = initial.clone(), path = PathState.new(), tm = Mat.IDENTITY, tlm = Mat.IDENTITY, compat = 0;
    for (const operation of decoded.operations) {
      if (++this.ops > MAX_OPS) return;
      const args = operation.operands, n = (index: number): number => args[index] === undefined ? 0 : num(args[index]!) ?? 0;
      switch (operation.operator) {
        case 'q': stack.push(state.clone()); if (stack.length > 64) stack.shift(); break;
        case 'Q': {const previous = stack.pop(); if (previous !== undefined) state = previous; break;}
        case 'cm': {if (args.length >= 6) {const matrix = Mat.fromSlice(Array.from({length: 6}, (_, index) => n(index))); if (matrix !== null) state.ctm = matrix.then(state.ctm);} break;}
        case 'w': state.lineWidth = Math.abs(n(0)); break;
        case 'J': state.lineCap = i64(n(0)) === 1n ? sk.LineCap.Round : i64(n(0)) === 2n ? sk.LineCap.Square : sk.LineCap.Butt; break;
        case 'j': state.lineJoin = i64(n(0)) === 1n ? sk.LineJoin.Round : i64(n(0)) === 2n ? sk.LineJoin.Bevel : sk.LineJoin.Miter; break;
        case 'M': state.miterLimit = max(n(0), 1); break;
        case 'd': {const values = args[0] === undefined ? [] : (nums(document, args[0]) ?? []).filter(value => Number.isFinite(value) && value >= 0); state.dash = values.length === 0 || values.every(value => value <= 0) ? null : [values, n(1)]; break;}
        case 'ri': case 'i': break;
        case 'gs': {const key = args[0] === undefined ? null : name(args[0]), raw = key === null ? null : resource(document, resources, 'ExtGState', key), dictionary = raw === null ? null : asDict(document, raw); if (dictionary !== null) this.applyExtgstate(state, dictionary, resources); break;}
        case 'm': {if (args.length >= 2) {const [x, y] = [n(0), n(1)]; path.builder.moveTo(f(x), f(y)); path.current = [x, y]; path.start = [x, y]; path.onlyRects = false; path.empty = false;} break;}
        case 'l': {if (args.length >= 2) {const [x, y] = [n(0), n(1)]; if (path.current === null) {path.builder.moveTo(f(x), f(y)); path.start = [x, y];} else path.builder.lineTo(f(x), f(y)); path.current = [x, y]; path.onlyRects = false; path.empty = false;} break;}
        case 'c': case 'v': case 'y': {
          const current = path.current ?? [n(0), n(1)]; let coordinates: number[];
          if (operation.operator === 'c' && args.length >= 6) coordinates = [n(0), n(1), n(2), n(3), n(4), n(5)];
          else if (operation.operator === 'v' && args.length >= 4) coordinates = [current[0], current[1], n(0), n(1), n(2), n(3)];
          else if (operation.operator === 'y' && args.length >= 4) coordinates = [n(0), n(1), n(2), n(3), n(2), n(3)]; else continue;
          if (path.current === null) {path.builder.moveTo(f(current[0]), f(current[1])); path.start = current;}
          path.builder.cubicTo(...coordinates.map(f)); path.current = [coordinates[4]!, coordinates[5]!]; path.onlyRects = false; path.empty = false; break;
        }
        case 'h': if (path.current !== null) {path.builder.close(); path.current = path.start;} break;
        case 're': {if (args.length >= 4) {const [x, y, w, h] = [n(0), n(1), n(2), n(3)]; path.builder.moveTo(f(x), f(y)); path.builder.lineTo(f(x + w), f(y)); path.builder.lineTo(f(x + w), f(y + h)); path.builder.lineTo(f(x), f(y + h)); path.builder.close(); path.current = [x, y]; path.start = [x, y]; path.rects.push([x, y, w, h]); path.empty = false;} break;}
        case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n': {
          const op = operation.operator; if (['s', 'b', 'b*'].includes(op) && path.current !== null) path.builder.close();
          const rule = op.endsWith('*') ? sk.FillRule.EvenOdd : sk.FillRule.Winding, fill = ['f', 'F', 'f*', 'B', 'B*', 'b', 'b*'].includes(op), stroke = ['S', 's', 'B', 'B*', 'b', 'b*'].includes(op);
          const finished = path; path = PathState.new(); const builder = finished.builder; finished.builder = sk.PathBuilder.new(); const user = builder.finish();
          if (user !== null) {const device = user.clone().transform(state.ctm.toTs()); if (device !== null) {if (fill) this.fillDevicePath(device, rule, state, resources, false); if (stroke) this.strokeDevicePath(device, user, state, resources);}}
          if (finished.pendingClip !== null) timed('render.apply_clip', () => this.applyClip(state, user, finished, finished.pendingClip!)); break;
        }
        case 'W': path.pendingClip = sk.FillRule.Winding; break;
        case 'W*': path.pendingClip = sk.FillRule.EvenOdd; break;
        case 'CS': case 'cs': {
          if (state.fixedColor) continue;
          const colour = args[0] === undefined ? ColorSpace.DeviceGray : ColorSpace.parse(document, args[0], resources) ?? ColorSpace.DeviceGray, rgb = colour.kind === 'Pattern' ? null : colour.toRgb(colour.initial());
          if (operation.operator === 'cs') {state.fillCs = colour; state.fillRgb = rgb; state.fillPattern = null;} else {state.strokeCs = colour; state.strokeRgb = rgb; state.strokePattern = null;} break;
        }
        case 'SC': case 'SCN': case 'sc': case 'scn': {
          if (state.fixedColor) continue;
          const fill = operation.operator.startsWith('s'), colour = fill ? state.fillCs : state.strokeCs, values = args.flatMap(arg => {const value = num(arg); return value === null ? [] : [value];});
          let rgb: Rgb | null, pattern: PdfObject | null;
          if (colour.value.kind === 'Pattern') {const last = args.at(-1), named = last === undefined ? null : name(last); pattern = named === null ? null : resource(document, resources, 'Pattern', named); rgb = colour.value.base !== null && values.length !== 0 ? colour.value.base.toRgb(values) : [0.5, 0.5, 0.5];}
          else {if (values.length === 0) continue; rgb = colour.toRgb(values); pattern = null;}
          if (fill) {state.fillRgb = rgb; state.fillPattern = pattern;} else {state.strokeRgb = rgb; state.strokePattern = pattern;} break;
        }
        case 'g': case 'G': case 'rg': case 'RG': case 'k': case 'K': {
          if (state.fixedColor) continue;
          const op = operation.operator, colour = op === 'g' || op === 'G' ? ColorSpace.DeviceGray : op === 'rg' || op === 'RG' ? ColorSpace.DeviceRGB : ColorSpace.DeviceCMYK, rgb = colour.toRgb(args.flatMap(arg => {const value = num(arg); return value === null ? [] : [value];}));
          if (/^[a-z]/u.test(op)) {state.fillCs = colour; state.fillRgb = rgb; state.fillPattern = null;} else {state.strokeCs = colour; state.strokeRgb = rgb; state.strokePattern = null;} break;
        }
        case 'BT': tm = Mat.IDENTITY; tlm = Mat.IDENTITY; break;
        case 'ET': break;
        case 'Tc': state.text.charSpacing = n(0); break;
        case 'Tw': state.text.wordSpacing = n(0); break;
        case 'Tz': state.text.hscale = n(0) / 100; break;
        case 'TL': state.text.leading = n(0); break;
        case 'Ts': state.text.rise = n(0); break;
        case 'Tr': state.text.renderMode = i64(n(0)); break;
        case 'Tf': {
          state.text.size = n(1); const key = args[0] === undefined ? null : name(args[0]), raw = key === null ? null : resource(document, resources, 'Font', key); state.text.font = raw === null ? null : this.shared.font(document, raw);
          if (state.text.font === null) state.text.font = this.shared.font(document, {kind: 'dictionary', value: new Map([['BaseFont', {kind: 'name', value: Buffer.from('Helvetica')}]])}); break;
        }
        case 'Td': tlm = Mat.translate(n(0), n(1)).then(tlm); tm = tlm; break;
        case 'TD': state.text.leading = -n(1); tlm = Mat.translate(n(0), n(1)).then(tlm); tm = tlm; break;
        case 'Tm': if (args.length >= 6) {const matrix = Mat.fromSlice(Array.from({length: 6}, (_, index) => n(index))); if (matrix !== null) {tlm = matrix; tm = tlm;}} break;
        case 'T*': tlm = Mat.translate(0, -state.text.leading).then(tlm); tm = tlm; break;
        case 'Tj': case "'": case '"': {
          if (operation.operator !== 'Tj') {if (operation.operator === '"' && args.length >= 3) {state.text.wordSpacing = n(0); state.text.charSpacing = n(1);} tlm = Mat.translate(0, -state.text.leading).then(tlm); tm = tlm;}
          const last = args.at(-1); if (last?.kind === 'string') tm = this.showText(last.value, tm, state, resources, depth); break;
        }
        case 'TJ': {
          const array = args[0]; if (array?.kind !== 'array') break;
          for (const item of array.value) if (item.kind === 'string') tm = this.showText(item.value, tm, state, resources, depth); else {const adjust = num(item); if (adjust !== null) tm = (state.text.font?.vertical ? Mat.translate(0, -adjust / 1000 * state.text.size) : Mat.translate(-adjust / 1000 * state.text.size * state.text.hscale, 0)).then(tm);}
          break;
        }
        case 'dZero': break;
        case 'dOne': state.fixedColor = true; break;
        case 'Do': {
          const key = args[0] === undefined ? null : name(args[0]), object = key === null ? null : resource(document, resources, 'XObject', key); if (object === null) break;
          const id = object.kind === 'reference' ? object.id : null, stream = asStream(document, object); if (stream === null) break;
          switch (spelling(getName(document, stream.dict, 'Subtype'))) {case 'Image': timed('render.image', () => this.drawImage(stream, id, state, resources)); break; case 'Form': this.drawForm(stream, state, resources, depth + 1); break; case 'PS': break; default: if (stream.dict.has('BBox')) this.drawForm(stream, state, resources, depth + 1); else if (stream.dict.has('Width')) this.drawImage(stream, id, state, resources);}
          break;
        }
        case 'BIX': {const index = args[0] === undefined ? null : inlineIndex(args[0]), stream = index === null ? undefined : inline[index]; if (stream !== undefined) this.drawImage(stream, null, state, resources); break;}
        case 'sh': {const key = args[0] === undefined ? null : name(args[0]), raw = key === null ? null : resource(document, resources, 'Shading', key); if (raw !== null) timed('render.sh', () => this.paintShading(deref(document, raw), state.ctm, state, null, state.effFillAlpha(), true)); break;}
        case 'BX': compat++; break;
        case 'EX': compat = Math.max(0, compat - 1); break;
        case 'BMC': case 'BDC': case 'EMC': case 'MP': case 'DP': break;
      }
    }
    void compat;
  }

  private applyExtgstate(state: GState, dictionary: PdfDictionary, resources: PdfDictionary | null): void {
    const document = this.doc;
    for (const [key, raw] of dictionary) {
      const value = deref(document, raw), numeric = num(value);
      switch (key) {
        case 'LW': if (numeric !== null) state.lineWidth = Math.abs(numeric); break;
        case 'LC': state.lineCap = i64(numeric ?? 0) === 1n ? sk.LineCap.Round : i64(numeric ?? 0) === 2n ? sk.LineCap.Square : sk.LineCap.Butt; break;
        case 'LJ': state.lineJoin = i64(numeric ?? 0) === 1n ? sk.LineJoin.Round : i64(numeric ?? 0) === 2n ? sk.LineJoin.Bevel : sk.LineJoin.Miter; break;
        case 'ML': if (numeric !== null) state.miterLimit = max(numeric, 1); break;
        case 'D': if (value.kind === 'array') {const first = value.value[0], second = value.value[1], values = first === undefined ? [] : nums(document, first) ?? [], phase = second === undefined ? 0 : num(deref(document, second)) ?? 0; state.dash = values.length === 0 || values.every(value => value <= 0) ? null : [values, phase];} break;
        case 'CA': if (numeric !== null) state.strokeAlpha = clamp(numeric, 0, 1); break;
        case 'ca': if (numeric !== null) state.fillAlpha = clamp(numeric, 0, 1); break;
        case 'BM': {const bytes = value.kind === 'name' ? value.value : value.kind === 'array' && value.value[0] !== undefined ? name(value.value[0]) : null, mode = spelling(bytes);
          switch (mode) {case 'Multiply': state.blend = sk.BlendMode.Multiply; break; case 'Screen': state.blend = sk.BlendMode.Screen; break; case 'Overlay': state.blend = sk.BlendMode.Overlay; break; case 'Darken': state.blend = sk.BlendMode.Darken; break; case 'Lighten': state.blend = sk.BlendMode.Lighten; break; case 'ColorDodge': state.blend = sk.BlendMode.ColorDodge; break; case 'ColorBurn': state.blend = sk.BlendMode.ColorBurn; break; case 'HardLight': state.blend = sk.BlendMode.HardLight; break; case 'SoftLight': state.blend = sk.BlendMode.SoftLight; break; case 'Difference': state.blend = sk.BlendMode.Difference; break; case 'Exclusion': state.blend = sk.BlendMode.Exclusion; break; case 'Hue': state.blend = sk.BlendMode.Hue; break; case 'Saturation': state.blend = sk.BlendMode.Saturation; break; case 'Color': state.blend = sk.BlendMode.Color; break; case 'Luminosity': state.blend = sk.BlendMode.Luminosity; break; default: state.blend = sk.BlendMode.SourceOver;}
          break;
        }
        case 'Font': if (value.kind === 'array') {const first = value.value[0], sizeRaw = value.value[1], size = sizeRaw === undefined ? null : num(deref(document, sizeRaw)); if (first !== undefined && size !== null) {const font = this.shared.font(document, first); if (font !== null) {state.text.font = font; state.text.size = size;}}} break;
      }
    }
    void resources;
  }

  private applyClip(state: GState, user: sk.Path | null, path: PathState, rule: sk.FillRule): void {
    if (user === null) {state.clipBox = Box2.new(0, 0, 0, 0); return;}
    if (path.onlyRects && path.rects.length === 1 && Math.abs(state.ctm.b) < 1e-9 && Math.abs(state.ctm.c) < 1e-9) {
      const rectangle = path.rects[0]!, box = Box2.new(rectangle[0], rectangle[1], rectangle[0] + rectangle[2], rectangle[1] + rectangle[3]).transformed(state.ctm);
      state.clipBox = state.clipBox.intersect(box); if (state.clipBox.isEmpty()) state.clipBox = Box2.new(0, 0, 0, 0); return;
    }
    const device = user.clone().transform(state.ctm.toTs()); if (device === null) return;
    const bounds = device.bounds(), box = Box2.new(bounds.left(), bounds.top(), bounds.right(), bounds.bottom());
    if (devicePathIsRect(device)) {state.clipBox = state.clipBox.intersect(box); if (state.clipBox.isEmpty()) state.clipBox = Box2.new(0, 0, 0, 0); return;}
    const newBox = state.clipBox.intersect(box);
    if (newBox.isEmpty()) {state.clipBox = Box2.new(0, 0, 0, 0); state.clipMask = null; return;}
    let parentIdentity = 0;
    if (state.clipMask !== null) {parentIdentity = this.maskIdentities.get(state.clipMask) ?? this.nextMaskIdentity++; this.maskIdentities.set(state.clipMask, parentIdentity);}
    const key = `${pathHash(device, state.clipBox)}/${parentIdentity}/${rule === sk.FillRule.EvenOdd}`, previous = this.shapeMasks.get(key);
    if (previous !== undefined) {state.clipMask = previous; state.clipBox = newBox; return;}
    const mask = timed('render.clip_mask', () => shapeMask(this.canvas.width(), this.canvas.height(), device, rule, newBox, state.clipMask));
    if (mask === null) return;
    if (this.shapeMasks.size > 256) this.shapeMasks.clear();
    this.shapeMasks.set(key, mask); state.clipMask = mask; state.clipBox = newBox;
  }

  private clipMaskFor(state: GState, bounds: sk.Rect | null): sk.Mask | null {
    if (state.clipMask !== null) return state.clipMask;
    const box = state.clipBox;
    if (box.x0 <= 0 && box.y0 <= 0 && box.x1 >= this.device.x1 && box.y1 >= this.device.y1) return null;
    if (bounds !== null && bounds.left() >= box.x0 - 1e-6 && bounds.top() >= box.y0 - 1e-6 && bounds.right() <= box.x1 + 1e-6 && bounds.bottom() <= box.y1 + 1e-6) return null;
    const toI32 = (value: number): number => Number(BigInt.asIntN(32, i64(clamp(round(value), -0x8000_0000, 0x7fff_ffff))));
    const key = [box.x0, box.y0, box.x1, box.y1].map(value => toI32(value * 4)).join('/'), previous = this.rectMasks.get(key); if (previous !== undefined) return previous;
    const mask = sk.Mask.new(this.canvas.width(), this.canvas.height()); if (mask === null) return null;
    const rectangle = sk.Rect.fromLtrb(f(box.x0), f(box.y0), f(box.x1), f(box.y1)); if (rectangle === null) return null;
    mask.fillPath(sk.PathBuilder.fromRect(rectangle), sk.FillRule.Winding, true, sk.Transform.identity());
    if (this.rectMasks.size > 64) this.rectMasks.clear(); this.rectMasks.set(key, mask); return mask;
  }
  private visible(state: GState, bounds: sk.Rect): boolean {const box = Box2.new(bounds.left(), bounds.top(), bounds.right(), bounds.bottom()); return !state.clipBox.intersect(box).isEmpty() || (box.width() === 0 || box.height() === 0) && !state.clipBox.isEmpty();}
  private static paintFor(rgb: Rgb, alpha: number, blend: sk.BlendMode): sk.Paint {const paint = sk.Paint.default(); paint.setColorRgba8(toU8(rgb[0]), toU8(rgb[1]), toU8(rgb[2]), toU8(alpha)); paint.antiAlias = true; paint.blendMode = blend; return paint;}

  private fillDevicePath(device: sk.Path, rule: sk.FillRule, state: GState, resources: PdfDictionary | null, isText: boolean): void {
    if (state.effFillAlpha() <= 1 / 512 || !this.visible(state, device.bounds())) return;
    if (state.fillPattern !== null) {timed('render.pattern_fill', () => this.fillWithPattern(device, rule, state.fillPattern!, state, resources)); return;}
    if (state.fillRgb === null) return;
    const paint = Interp.paintFor(state.fillRgb, state.effFillAlpha(), state.effBlend()), mask = this.clipMaskFor(state, device.bounds());
    timed(isText ? 'render.glyph_fill' : 'render.path_fill', () => this.canvas.fillPath(device, paint, rule, sk.Transform.identity(), mask));
  }
  private strokeOf(state: GState): sk.Stroke {
    const scale = state.ctm.meanScale(), width = max(state.lineWidth * scale, 1); let dash: sk.StrokeDash | null = null;
    if (state.dash !== null) {const [pattern, phase] = state.dash, values = pattern.map(value => f(value * scale)); if (values.length % 2 === 1) values.push(...values); if (!values.every(value => value <= 0) && values.every(Number.isFinite)) dash = sk.StrokeDash.new(values, f(phase * scale));}
    return {width: f(width), miterLimit: f(state.miterLimit), lineCap: state.lineCap, lineJoin: state.lineJoin, dash};
  }
  private strokeDevicePath(device: sk.Path, user: sk.Path, state: GState, resources: PdfDictionary | null): void {
    if (state.effStrokeAlpha() <= 1 / 512) return;
    const stroke = this.strokeOf(state), bounds = device.bounds(), grow = stroke.width, grown = sk.Rect.fromLtrb(f(bounds.left() - grow), f(bounds.top() - grow), f(bounds.right() + grow), f(bounds.bottom() + grow));
    if (grown === null || !this.visible(state, grown)) return;
    if (state.strokePattern !== null) {const outline = device.stroke(stroke, 1); if (outline !== null) this.fillWithPattern(outline, sk.FillRule.Winding, state.strokePattern, state, resources); return;}
    if (state.strokeRgb === null) return;
    const paint = Interp.paintFor(state.strokeRgb, state.effStrokeAlpha(), state.effBlend()), mask = this.clipMaskFor(state, grown);
    timed('render.stroke', () => this.canvas.strokePath(device, paint, stroke, sk.Transform.identity(), mask)); void user;
  }

  private showText(bytes: Uint8Array, matrix: Mat, state: GState, resources: PdfDictionary | null, depth: number): Mat {
    const font = state.text.font; if (font === null) return matrix;
    const text = state.text, mode = text.renderMode, invisible = mode === 3n || mode === 7n, fill = [0n, 2n, 4n, 6n].includes(mode), stroke = [1n, 2n, 5n, 6n].includes(mode);
    for (const [code, cid, singleByte] of font.decode(bytes)) {
      const advance = font.advance(code, cid), transform = Mat.new(text.size * text.hscale, 0, 0, text.size, 0, text.rise).then(matrix).then(state.ctm);
      if (!invisible) {
        if (font.type3 !== null) this.drawType3Glyph(font, font.type3, code, transform, state, resources, depth);
        else {
          const glyph = font.glyph(code, cid);
          if (glyph !== null) {const device = glyph.clone().transform(transform.toTs()); if (device !== null) {if (fill) this.fillDevicePath(device, sk.FillRule.Winding, state, resources, true); if (stroke) {const strokeState = state.clone(); strokeState.lineWidth = state.lineWidth; this.strokeDevicePath(device, device, strokeState, resources);}}}
          else if (!font.hasProgram() && (fill || stroke)) this.drawMissingGlyphBox(advance, transform, state);
        }
      }
      let delta = font.vertical ? 0 : advance * text.size + text.charSpacing; if (singleByte && code === 32) delta += text.wordSpacing;
      if (font.vertical) matrix = Mat.translate(0, -(text.size + text.charSpacing + (singleByte && code === 32 ? text.wordSpacing : 0))).then(matrix);
      else matrix = Mat.translate(delta * text.hscale, 0).then(matrix);
    }
    return matrix;
  }
  private drawMissingGlyphBox(width: number, matrix: Mat, state: GState): void {
    if (!this.warnedNoFace) {this.warnedNoFace = true; console.error('docling-pdf: no fallback font face on this host — text without an embedded font is drawn as boxes (install Liberation/DejaVu fonts, or point DOCLING_RS_FONT_DIRS at a font directory)');}
    const w = width > 0 ? width : 0.5, points = [matrix.apply(0, -0.2), matrix.apply(w, -0.2), matrix.apply(w, 0.8), matrix.apply(0, 0.8)], builder = sk.PathBuilder.new();
    builder.moveTo(f(points[0]![0]), f(points[0]![1])); for (const [x, y] of points.slice(1)) builder.lineTo(f(x), f(y)); builder.close();
    const path = builder.finish(); if (path === null) return;
    const paint = sk.Paint.default(); paint.setColorRgba8(0x10, 0x70, 0xc0, 0xff); paint.antiAlias = true;
    const stroke = {...sk.Stroke.default(), width: f(0.5)}, mask = this.clipMaskFor(state, path.bounds()); this.canvas.strokePath(path, paint, stroke, sk.Transform.identity(), mask);
  }
  private drawType3Glyph(font: LoadedFont, type3: Type3, code: number, matrix: Mat, state: GState, resources: PdfDictionary | null, depth: number): void {
    if (this.type3Depth > 4 || depth > MAX_DEPTH) return;
    const name = font.type3GlyphName(code); if (name === null) return;
    const id = type3.charProcs.get(name); if (id === undefined) return;
    const stream = this.doc.getObject(id); if (stream?.kind !== 'stream') return;
    const content = this.doc.decompressStream(stream.value); if (content === null) return;
    const glyphState = state.clone(); glyphState.ctm = type3.fontMatrix.then(matrix);
    this.type3Depth++; this.run(content, type3.resources ?? resources, glyphState, depth + 1); this.type3Depth--;
  }
  private drawForm(stream: PdfStream, state: GState, parentResources: PdfDictionary | null, depth: number): void {
    if (depth > MAX_DEPTH) return;
    const document = this.doc, dictionary = stream.dict, formState = state.clone();
    if (getDict(document, dictionary, 'Group') !== null) {formState.groupAlpha = state.effFillAlpha(); formState.groupBlend = state.effBlend(); formState.fillAlpha = 1; formState.strokeAlpha = 1; formState.blend = sk.BlendMode.SourceOver;}
    const rawMatrix = get(document, dictionary, 'Matrix'), values = rawMatrix === null ? null : nums(document, rawMatrix), matrix = values === null ? null : Mat.fromSlice(values); if (matrix !== null) formState.ctm = matrix.then(formState.ctm);
    const bbox = get(document, dictionary, 'BBox'), bounds = bbox === null ? null : nums(document, bbox);
    if (bounds?.length === 4) {
      const x0 = min(bounds[0]!, bounds[2]!), y0 = min(bounds[1]!, bounds[3]!), x1 = max(bounds[0]!, bounds[2]!), y1 = max(bounds[1]!, bounds[3]!), builder = sk.PathBuilder.new();
      builder.moveTo(f(x0), f(y0)); builder.lineTo(f(x1), f(y0)); builder.lineTo(f(x1), f(y1)); builder.lineTo(f(x0), f(y1)); builder.close();
      const path = PathState.new(); path.rects = [[x0, y0, x1 - x0, y1 - y0]]; path.empty = false;
      this.applyClip(formState, builder.finish(), path, sk.FillRule.Winding); if (formState.clipBox.isEmpty()) return;
    }
    const resources = getDict(document, dictionary, 'Resources') ?? parentResources, content = document.decompressStream(stream); if (content === null) return;
    this.run(content, resources, formState, depth);
  }
  private drawImage(stream: PdfStream, id: ObjectId | null, state: GState, resources: PdfDictionary | null): void {
    if (state.effFillAlpha() <= 1 / 512) return;
    const document = this.doc, [bx0, by0, bx1, by1] = state.ctm.unitBbox(), deviceBox = Box2.new(bx0, by0, bx1, by1);
    if (state.clipBox.intersect(deviceBox).isEmpty()) return;
    const w = state.ctm.applyVec(1, 0), h = state.ctm.applyVec(0, 1), destinationWidth = max(Math.hypot(w[0], w[1]), 1), destinationHeight = max(Math.hypot(h[0], h[1]), 1), target: [number, number] = [u32(Math.ceil(destinationWidth)), u32(Math.ceil(destinationHeight))];
    const isMask = getBool(document, stream.dict, 'ImageMask') ?? getBool(document, stream.dict, 'IM') ?? false;
    if (isMask && state.fillRgb === null) return;
    const fill: Rgb = isMask && state.fillRgb !== null ? [toU8(state.fillRgb[0]), toU8(state.fillRgb[1]), toU8(state.fillRgb[2])] : [0, 0, 0];
    const size = image.declaredSize(document, stream.dict), ux = max(Math.hypot(this.base.a, this.base.b), 1e-9), uy = max(Math.hypot(this.base.c, this.base.d), 1e-9);
    const reduction = size === null ? 0 : image.codecReductionShift((bx1 - bx0) / ux, (by1 - by0) / uy, size[0], size[1], this.bitmapHint);
    const key = id === null ? null : `${id[0]}:${id[1]}/${target[0]}/${target[1]}/${fill.join(',')}`;
    let decoded = key === null ? undefined : this.images.get(key);
    if (decoded === undefined) {
      try {decoded = timed('render.image_decode', () => image.rasterize(this.shared.loadImage(document, stream, id, resources, reduction), fill, target, this.shared.cmyk));}
      catch (cause) {debugLog(`docling-pdf render: image skipped (${String(cause)})`); return;}
      if (key !== null) {if (this.images.size > 256) this.images.clear(); this.images.set(key, decoded);}
    }
    const width = decoded.pixmap.width(), height = decoded.pixmap.height();
    debugLog(`docling-pdf render: image ${id?.join(':') ?? 'None'} reduction 1/${1 << reduction} → pixmap ${width}×${height} (src ${decoded.srcWidth}×${decoded.srcHeight}) for [${target.join(', ')}] px`);
    const matrix = Mat.new(1 / width, 0, 0, -1 / height, 0, 1).then(state.ctm), paint: sk.PixmapPaint = {opacity: f(state.effFillAlpha()), blendMode: state.effBlend(), quality: destinationWidth >= width && destinationHeight >= height && width * height < 4 ? sk.FilterQuality.Nearest : sk.FilterQuality.Bilinear};
    const bounds = sk.Rect.fromLtrb(f(deviceBox.x0), f(deviceBox.y0), f(deviceBox.x1), f(deviceBox.y1)), mask = this.clipMaskFor(state, bounds);
    this.canvas.drawPixmap(0, 0, decoded.pixmap.asRef(), paint, matrix.toTs(), mask);
  }

  private paintShading(shading: PdfObject, matrix: Mat, state: GState, area: readonly [sk.Path, sk.FillRule] | null, alpha: number, background: boolean): void {
    const document = this.doc, dictionary = asDict(document, shading); if (dictionary === null) return;
    const kind = getInt(document, dictionary, 'ShadingType') ?? 0n, colourObject = get(document, dictionary, 'ColorSpace'), colour = colourObject === null ? ColorSpace.DeviceRGB : ColorSpace.parse(document, colourObject, null) ?? ColorSpace.DeviceRGB;
    const rawFunction = dictionary.get('Function'), function_ = rawFunction === undefined ? null : Function.parse(document, rawFunction), mask = this.clipMaskFor(state, area?.[0].bounds() ?? null);
    let region: sk.Path;
    if (area !== null) region = area[0].clone();
    else {const box = state.clipBox, rectangle = sk.Rect.fromLtrb(f(box.x0), f(box.y0), f(box.x1), f(box.y1)); if (rectangle === null) return; region = sk.PathBuilder.fromRect(rectangle);}
    const rule = area?.[1] ?? sk.FillRule.Winding; void background;
    if (kind === 2n || kind === 3n) {
      const coordinatesRaw = get(document, dictionary, 'Coords'), coordinates = coordinatesRaw === null ? null : nums(document, coordinatesRaw); if (coordinates === null) return;
      const domainRaw = get(document, dictionary, 'Domain'), domain = domainRaw === null ? [0, 1] : nums(document, domainRaw) ?? [0, 1], extendRaw = get(document, dictionary, 'Extend');
      const extend = extendRaw?.kind === 'array' ? extendRaw.value.map(value => {const object = deref(document, value); return object.kind === 'boolean' && object.value;}) : [false, false];
      if (function_ === null) return;
      const stops = sampleStops(function_, colour, domain, alpha, extend[0] ?? false, extend[1] ?? false); if (stops.length < 2) return;
      let shader: sk.Shader | null;
      if (kind === 2n) {if (coordinates.length < 4) return; shader = sk.LinearGradient.new(sk.Point.fromXy(f(coordinates[0]!), f(coordinates[1]!)), sk.Point.fromXy(f(coordinates[2]!), f(coordinates[3]!)), stops, sk.SpreadMode.Pad, matrix.toTs());}
      else {if (coordinates.length < 6) return; shader = sk.RadialGradient.new(sk.Point.fromXy(f(coordinates[0]!), f(coordinates[1]!)), f(max(coordinates[2]!, 0)), sk.Point.fromXy(f(coordinates[3]!), f(coordinates[4]!)), f(max(coordinates[5]!, 0)), stops, sk.SpreadMode.Pad, matrix.toTs());}
      if (shader === null) return;
      const paint: sk.Paint = {shader, blendMode: state.effBlend(), antiAlias: true, forceHqPipeline: false, colorspace: sk.ColorSpace.Linear};
      this.canvas.fillPath(region, paint, rule, sk.Transform.identity(), mask); return;
    }
    if (kind === 1n) {
      const domainRaw = get(document, dictionary, 'Domain'), domain = domainRaw === null ? [0, 1, 0, 1] : nums(document, domainRaw) ?? [0, 1, 0, 1];
      const matrixRaw = get(document, dictionary, 'Matrix'), values = matrixRaw === null ? null : nums(document, matrixRaw), functionMatrix = values === null ? Mat.IDENTITY : Mat.fromSlice(values) ?? Mat.IDENTITY;
      if (function_ === null || domain.length < 4) return;
      const SIDE = 64, pixmap = sk.Pixmap.new(SIDE, SIDE); if (pixmap === null) return;
      const pixels = pixmap.pixelsMut();
      for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
        const u = domain[0]! + (domain[1]! - domain[0]!) * (x + 0.5) / SIDE, v = domain[2]! + (domain[3]! - domain[2]!) * (y + 0.5) / SIDE, rgb = colour.toRgb(function_.eval([u, v])) ?? [0, 0, 0];
        pixels[y * SIDE + x] = sk.PremultipliedColorU8.fromRgba(toU8(rgb[0]), toU8(rgb[1]), toU8(rgb[2]), 255) ?? sk.PremultipliedColorU8.TRANSPARENT;
      }
      const transform = Mat.new((domain[1]! - domain[0]!) / SIDE, 0, 0, (domain[3]! - domain[2]!) / SIDE, domain[0]!, domain[2]!).then(functionMatrix).then(matrix);
      const shader = sk.Pattern.new(pixmap.asRef(), sk.SpreadMode.Pad, sk.FilterQuality.Bilinear, f(alpha), transform.toTs()), paint: sk.Paint = {shader, blendMode: state.effBlend(), antiAlias: true, forceHqPipeline: false, colorspace: sk.ColorSpace.Linear};
      this.canvas.fillPath(region, paint, rule, sk.Transform.identity(), mask); return;
    }
    if (kind >= 4n && kind <= 7n) {
      const stream = asStream(document, shading), data = stream === null ? null : document.decompressStream(stream); if (data === null) return;
      let regionMask: sk.Mask | null = mask;
      if (area !== null) {
        if (mask !== null) regionMask = mask.clone();
        else {regionMask = sk.Mask.new(this.canvas.width(), this.canvas.height()); if (regionMask === null) return; const rectangle = sk.Rect.fromLtrb(0, 0, f(this.device.x1), f(this.device.y1)); if (rectangle === null) throw new Error('original valid canvas rectangle'); regionMask.fillPath(sk.PathBuilder.fromRect(rectangle), sk.FillRule.Winding, true, sk.Transform.identity());}
        regionMask.intersectPath(region, rule, true, sk.Transform.identity());
      }
      this.paintMesh(kind, dictionary, data, colour, function_, matrix, state, regionMask, alpha);
    }
  }

  private paintMesh(kind: bigint, dictionary: PdfDictionary, data: Uint8Array, colour: ColorSpace, function_: Function | null, matrix: Mat, state: GState, mask: sk.Mask | null, alpha: number): void {
    const document = this.doc, integer = (key: string, fallback: bigint, lo: bigint, hi: bigint): number => {const value = getInt(document, dictionary, key) ?? fallback; return Number(value < lo ? lo : value > hi ? hi : value);};
    const bpc = integer('BitsPerCoordinate', 16n, 1n, 32n), componentBits = integer('BitsPerComponent', 16n, 1n, 16n), flagBits = integer('BitsPerFlag', 8n, 2n, 8n), decodeRaw = get(document, dictionary, 'Decode'), decode = decodeRaw === null ? [] : nums(document, decodeRaw) ?? [], components = function_ === null ? colour.components() : 1;
    if (decode.length < 4 + 2 * components) return;
    const reader = new BitReader(data);
    const readValue = (bits: number, lo: number, hi: number): number | null => {const value = reader.read(bits); return value === null ? null : lo + value * (hi - lo) / (bits >= 32 ? 0xffff_ffff : Number((1n << BigInt(bits)) - 1n));};
    const colorOf = (values: readonly number[]): Rgb => colour.toRgb(function_ === null ? [...values] : function_.eval(values.slice(0, 1))) ?? [0, 0, 0];
    const triangles: Triangle[] = [], patches: Patch[] = [];
    const readVertex = (): Vertex | null => {
      const x = readValue(bpc, decode[0]!, decode[1]!), y = readValue(bpc, decode[2]!, decode[3]!); if (x === null || y === null) return null;
      const values: number[] = []; for (let channel = 0; channel < components; channel++) {const value = readValue(componentBits, decode[4 + 2 * channel]!, decode[5 + 2 * channel]!); if (value === null) return null; values.push(value);}
      return [[x, y], colorOf(values)];
    };
    if (kind === 4n) {
      let previous: Vertex[] = [], count = 0;
      while (true) {
        const flag = reader.read(flagBits); if (flag === null) break;
        const vertex = readVertex(); if (vertex === null) break; reader.align();
        if (flag === 0) {const triangle = [vertex]; for (let index = 0; index < 2; index++) {reader.read(flagBits); const next = readVertex(); if (next === null) break; reader.align(); triangle.push(next);} if (triangle.length === 3) previous = triangle; else break;}
        else if (previous.length === 3) previous = flag === 1 ? [previous[1]!, previous[2]!, vertex] : [previous[0]!, previous[2]!, vertex];
        else break;
        triangles.push([[previous[0]![0], previous[1]![0], previous[2]![0]], mean3([previous[0]![1], previous[1]![1], previous[2]![1]])]); if (++count > 200_000) break;
      }
    } else if (kind === 5n) {
      const rawPerRow = getInt(document, dictionary, 'VerticesPerRow') ?? 2n, perRow = Number(rawPerRow < 2n ? 2n : rawPerRow), rows: Vertex[][] = [];
      while (true) {const row: Vertex[] = []; for (let index = 0; index < perRow; index++) {const vertex = readVertex(); if (vertex === null) break; row.push(vertex);} if (row.length < perRow) break; rows.push(row); if (rows.length > 4096) break;}
      for (let row = 1; row < rows.length; row++) for (let col = 1; col < perRow; col++) {const a = rows[row - 1]![col - 1]!, b = rows[row - 1]![col]!, c = rows[row]![col - 1]!, d = rows[row]![col]!; triangles.push([[a[0], b[0], c[0]], mean3([a[1], b[1], c[1]])], [[b[0], d[0], c[0]], mean3([b[1], d[1], c[1]])]);}
    } else if (kind === 6n || kind === 7n) {
      const pointCount = kind === 6n ? 12 : 16; let previousPoints: Pair[] = [], previousColours: Rgb[] = [];
      while (true) {
        const flag = reader.read(flagBits); if (flag === null) break;
        const np = flag === 0 ? pointCount : pointCount - 4, nc = flag === 0 ? 4 : 2, points: Pair[] = [], colours: Rgb[] = []; let okay = true;
        for (let index = 0; index < np; index++) {const x = readValue(bpc, decode[0]!, decode[1]!), y = readValue(bpc, decode[2]!, decode[3]!); if (x === null || y === null) {okay = false; break;} points.push([x, y]);}
        if (!okay) break;
        for (let index = 0; index < nc; index++) {const values: number[] = []; for (let channel = 0; channel < components; channel++) {const value = readValue(componentBits, decode[4 + channel * 2]!, decode[5 + channel * 2]!); if (value === null) {okay = false; break;} values.push(value);} if (!okay) break; colours.push(colorOf(values));}
        if (!okay) break; reader.align();
        let fullPoints: Pair[], fullColours: Rgb[];
        if (flag === 0 || previousPoints.length < 12) {if (flag !== 0) break; fullPoints = [...points]; fullColours = [...colours];}
        else {
          const p = previousPoints, c = previousColours;
          const edge = flag === 1 ? [p[3]!, p[4]!, p[5]!, p[6]!] : flag === 2 ? [p[6]!, p[7]!, p[8]!, p[9]!] : [p[9]!, p[10]!, p[11]!, p[0]!];
          const edgeColours = flag === 1 ? [c[1]!, c[2]!] : flag === 2 ? [c[2]!, c[3]!] : [c[3]!, c[0]!]; fullPoints = [...edge, ...points]; fullColours = [...edgeColours, ...colours];
        }
        if (fullPoints.length < 12 || fullColours.length < 4) break;
        patches.push([fullPoints.slice(0, 12), mean4(fullColours)]); previousPoints = fullPoints; previousColours = fullColours; if (patches.length > 50_000) break;
      }
    }
    const transform = matrix.toTs();
    for (const [points, colour] of triangles) {
      const builder = sk.PathBuilder.new(); builder.moveTo(f(points[0][0]), f(points[0][1])); builder.lineTo(f(points[1][0]), f(points[1][1])); builder.lineTo(f(points[2][0]), f(points[2][1])); builder.close();
      const path = builder.finish()?.transform(transform) ?? null;
      if (path !== null) {const paint = Interp.paintFor(colour, alpha, state.effBlend()); paint.antiAlias = false; this.canvas.fillPath(path, paint, sk.FillRule.Winding, sk.Transform.identity(), mask);}
    }
    for (const [points, colour] of patches) {
      const builder = sk.PathBuilder.new(); builder.moveTo(f(points[0]![0]), f(points[0]![1]));
      for (let index = 0; index < 4; index++) {const a = points[(3 * index + 1) % 12]!, b = points[(3 * index + 2) % 12]!, c = points[(3 * index + 3) % 12]!; builder.cubicTo(f(a[0]), f(a[1]), f(b[0]), f(b[1]), f(c[0]), f(c[1]));}
      builder.close(); const path = builder.finish()?.transform(transform) ?? null;
      if (path !== null) {const paint = Interp.paintFor(colour, alpha, state.effBlend()); paint.antiAlias = false; this.canvas.fillPath(path, paint, sk.FillRule.Winding, sk.Transform.identity(), mask);}
    }
  }

  private fillWithPattern(device: sk.Path, rule: sk.FillRule, pattern: PdfObject, state: GState, resources: PdfDictionary | null): void {
    const document = this.doc, dictionary = asDict(document, pattern); if (dictionary === null) return;
    const type = getInt(document, dictionary, 'PatternType') ?? 2n, rawMatrix = get(document, dictionary, 'Matrix'), matrixValues = rawMatrix === null ? null : nums(document, rawMatrix), patternMatrix = matrixValues === null ? Mat.IDENTITY : Mat.fromSlice(matrixValues) ?? Mat.IDENTITY, matrix = patternMatrix.then(this.patternBase(state));
    if (type === 2n) {const shading = get(document, dictionary, 'Shading'); if (shading !== null) this.paintShading(shading, matrix, state, [device, rule], state.effFillAlpha(), false); return;}
    const stream = asStream(document, pattern); if (stream === null) return;
    const rawBox = get(document, dictionary, 'BBox'), bbox = rawBox === null ? null : nums(document, rawBox); if (bbox?.length !== 4) return;
    let xstep = Math.abs(getNum(document, dictionary, 'XStep') ?? bbox[2]! - bbox[0]!), ystep = Math.abs(getNum(document, dictionary, 'YStep') ?? bbox[3]! - bbox[1]!);
    if (xstep < 1e-9) xstep = max(Math.abs(bbox[2]! - bbox[0]!), 1e-3); if (ystep < 1e-9) ystep = max(Math.abs(bbox[3]! - bbox[1]!), 1e-3);
    const paintType = getInt(document, dictionary, 'PaintType') ?? 1n, scale = max(matrix.maxScale(), 1e-6), width = clamp(Math.ceil(xstep * scale), 1, 2048), height = clamp(Math.ceil(ystep * scale), 1, 2048), sx = width / xstep, sy = height / ystep, x0 = min(bbox[0]!, bbox[2]!), y0 = min(bbox[1]!, bbox[3]!);
    const toTile = Mat.new(sx, 0, 0, -sy, -x0 * sx, (y0 + ystep) * sy), tile = sk.Pixmap.new(u32(width), u32(height)); if (tile === null) return;
    tile.fill(sk.Color.TRANSPARENT);
    const content = document.decompressStream(stream); if (content === null) return;
    const inner = new Interp(document, tile, Box2.new(0, 0, width, height), this.shared, this.bitmapHint); inner.ops = this.ops; inner.warnedNoFace = this.warnedNoFace; inner.type3Depth = this.type3Depth; inner.base = toTile;
    const tileState = inner.initialState(toTile); if (paintType === 2n) {tileState.fixedColor = true; tileState.fillRgb = state.fillRgb; tileState.strokeRgb = state.fillRgb;}
    inner.run(content, getDict(document, stream.dict, 'Resources') ?? resources, tileState, MAX_DEPTH - 2); this.ops = inner.ops;
    const inverse = toTile.invert(); if (inverse === null) return;
    const shader = sk.Pattern.new(inner.canvas.asRef(), sk.SpreadMode.Repeat, sk.FilterQuality.Bilinear, f(state.effFillAlpha()), inverse.then(matrix).toTs()), paint: sk.Paint = {shader, blendMode: state.effBlend(), antiAlias: true, forceHqPipeline: false, colorspace: sk.ColorSpace.Linear}, mask = this.clipMaskFor(state, device.bounds());
    this.canvas.fillPath(device, paint, rule, sk.Transform.identity(), mask);
  }
  private patternBase(state: GState): Mat {void state; return this.base;}
}
