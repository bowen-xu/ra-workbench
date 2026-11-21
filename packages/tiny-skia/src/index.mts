/**
 * Workbench-owned tiny-skia compatibility surface.
 *
 * The migrated renderer was written against the Rust tiny-skia API.  CanvasKit
 * supplies the actual Skia raster/path/shader implementation; this package
 * keeps the renderer's synchronous value objects and ownership boundaries.
 */
import CanvasKitInit from 'canvaskit-wasm';
import {createRequire} from 'node:module';

type CK = any;
const require = createRequire(import.meta.url);
const CanvasKit: CK = await (CanvasKitInit as any)({
  locateFile: (file: string): string => require.resolve(`canvaskit-wasm/bin/${file}`),
});

const matrix = (t: Transform): number[] => [t.a, t.c, t.e, t.b, t.d, t.f, 0, 0, 1];
const clampByte = (value: number): number => Math.max(0, Math.min(255, Math.trunc(value)));

export class Point {
  private constructor(readonly x: number, readonly y: number) {}
  static fromXy(x: number, y: number): Point { return new Point(x, y); }
}

export class Rect {
  private constructor(private readonly x0: number, private readonly y0: number, private readonly x1: number, private readonly y1: number) {}
  static fromLtrb(left: number, top: number, right: number, bottom: number): Rect | null {
    return [left, top, right, bottom].every(Number.isFinite) && right >= left && bottom >= top ? new Rect(left, top, right, bottom) : null;
  }
  left(): number { return this.x0; }
  top(): number { return this.y0; }
  right(): number { return this.x1; }
  bottom(): number { return this.y1; }
  width(): number { return this.x1 - this.x0; }
  height(): number { return this.y1 - this.y0; }
}

export class Transform {
  private constructor(readonly a: number, readonly b: number, readonly c: number, readonly d: number, readonly e: number, readonly f: number) {}
  static identity(): Transform { return new Transform(1, 0, 0, 1, 0, 0); }
  static fromRow(...values: number[]): Transform { const [a, b, c, d, e, f] = values; return new Transform(a ?? 1, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0); }
  static fromTranslate(x: number, y: number): Transform { return new Transform(1, 0, 0, 1, x, y); }
  then(next: Transform): Transform {
    return new Transform(
      next.a * this.a + next.c * this.b,
      next.b * this.a + next.d * this.b,
      next.a * this.c + next.c * this.d,
      next.b * this.c + next.d * this.d,
      next.a * this.e + next.c * this.f + next.e,
      next.b * this.e + next.d * this.f + next.f,
    );
  }
}

export class Color {
  static readonly WHITE = new Color(255, 255, 255, 255);
  static readonly TRANSPARENT = new Color(0, 0, 0, 0);
  private constructor(readonly r: number, readonly g: number, readonly b: number, readonly a: number) {}
  static fromRgba8(r: number, g: number, b: number, a: number): Color { return new Color(clampByte(r), clampByte(g), clampByte(b), clampByte(a)); }
  asFloat(): number[] { return [this.r / 255, this.g / 255, this.b / 255, this.a / 255]; }
}

export enum FillRule { Winding = 0, EvenOdd = 1 }
export enum LineCap { Butt = 0, Round = 1, Square = 2 }
export enum LineJoin { Miter = 0, Round = 1, Bevel = 2 }
export enum BlendMode {
  Clear = 'clear', Src = 'src', Dst = 'dst', SourceOver = 'srcOver', DstOver = 'dstOver', SrcIn = 'srcIn',
  DstIn = 'dstIn', SrcOut = 'srcOut', DstOut = 'dstOut', SrcATop = 'srcATop', DstATop = 'dstATop', Xor = 'xor',
  Plus = 'plus', Modulate = 'modulate', Screen = 'screen', Overlay = 'overlay', Darken = 'darken', Lighten = 'lighten',
  ColorDodge = 'colorDodge', ColorBurn = 'colorBurn', HardLight = 'hardLight', SoftLight = 'softLight', Difference = 'difference',
  Exclusion = 'exclusion', Multiply = 'multiply', Hue = 'hue', Saturation = 'saturation', Color = 'color', Luminosity = 'luminosity',
}
export enum FilterQuality { Nearest = 0, Bilinear = 1 }
export enum SpreadMode { Pad = 0, Repeat = 1, Reflect = 2 }
export enum ColorSpace { Linear = 0 }

type Segment = {kind: 'MoveTo' | 'LineTo'; point: Point} | {kind: 'QuadTo' | 'CubicTo' | 'Close'};

const ckBlend = (mode: BlendMode): CK => {
  const names: Record<string, string> = {srcOver: 'SrcOver', src: 'Src', dst: 'Dst', clear: 'Clear', dstOver: 'DstOver', srcIn: 'SrcIn', dstIn: 'DstIn', srcOut: 'SrcOut', dstOut: 'DstOut', srcATop: 'SrcATop', dstATop: 'DstATop', xor: 'Xor', plus: 'Plus', modulate: 'Modulate', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten', colorDodge: 'ColorDodge', colorBurn: 'ColorBurn', hardLight: 'HardLight', softLight: 'SoftLight', difference: 'Difference', exclusion: 'Exclusion', multiply: 'Multiply', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity'};
  return CanvasKit.BlendMode[names[mode] ?? 'SrcOver'];
};

export class Path {
  constructor(readonly ck: CK) {}
  clone(): Path { return new Path(this.ck.copy()); }
  transform(t: Transform): Path | null { const b = new CanvasKit.PathBuilder(); b.addPath(this.ck, matrix(t)); return new Path(b.detach()); }
  bounds(): Rect { const b = this.ck.getBounds(); return Rect.fromLtrb(b[0], b[1], b[2], b[3])!; }
  points(): Point[] {
    const commands: number[] = Array.from(this.ck.toCmds()), points: Point[] = [];
    for (let i = 0; i < commands.length;) { const verb = commands[i++]!; if (verb === 0 || verb === 1) points.push(Point.fromXy(commands[i++]!, commands[i++]!)); else if (verb === 2) { points.push(Point.fromXy(commands[i + 2]!, commands[i + 3]!)); i += 4; } else if (verb === 4) { points.push(Point.fromXy(commands[i + 4]!, commands[i + 5]!)); i += 6; } }
    return points;
  }
  verbs(): number[] {
    const commands: number[] = Array.from(this.ck.toCmds()), verbs: number[] = [];
    for (let i = 0; i < commands.length;) { const verb = commands[i++]!; verbs.push(verb); i += verb === 0 || verb === 1 ? 2 : verb === 2 ? 4 : verb === 4 ? 6 : 0; }
    return verbs;
  }
  segments(): Segment[] {
    const commands: number[] = Array.from(this.ck.toCmds()), out: Segment[] = [];
    for (let i = 0; i < commands.length;) { const verb = commands[i++]!; if (verb === 0) { out.push({kind: 'MoveTo', point: Point.fromXy(commands[i++]!, commands[i++]!)}); } else if (verb === 1) { out.push({kind: 'LineTo', point: Point.fromXy(commands[i++]!, commands[i++]!)}); } else if (verb === 2) { i += 4; out.push({kind: 'QuadTo'}); } else if (verb === 4) { i += 6; out.push({kind: 'CubicTo'}); } else if (verb === 5) out.push({kind: 'Close'}); }
    return out;
  }
  stroke(stroke: Stroke, _scale: number): Path | null { return new Path(this.ck.makeStroked(stroke.width, stroke.miterLimit, CanvasKit.StrokeCap.Butt, CanvasKit.StrokeJoin.Miter)); }
}

export class PathBuilder {
  private readonly builder: CK;
  constructor(builder: CK = new CanvasKit.PathBuilder()) { this.builder = builder; }
  static new(): PathBuilder { return new PathBuilder(new CanvasKit.PathBuilder()); }
  static fromRect(rect: Rect): Path { const b = new CanvasKit.PathBuilder(); b.addRect([rect.left(), rect.top(), rect.right(), rect.bottom()]); return new Path(b.detach()); }
  moveTo(x: number, y: number): void { this.builder.moveTo(x, y); }
  lineTo(x: number, y: number): void { this.builder.lineTo(x, y); }
  quadTo(x1: number, y1: number, x: number, y: number): void { this.builder.quadTo(x1, y1, x, y); }
  cubicTo(...values: number[]): void { const [x1, y1, x2, y2, x, y] = values; this.builder.cubicTo(x1 ?? 0, y1 ?? 0, x2 ?? 0, y2 ?? 0, x ?? 0, y ?? 0); }
  close(): void { this.builder.close(); }
  pushPath(path: Path): void { this.builder.addPath(path.ck); }
  finish(): Path | null { return new Path(this.builder.detach()); }
}

export class PremultipliedColorU8 {
  static readonly TRANSPARENT = new PremultipliedColorU8(0, 0, 0, 0);
  private constructor(readonly r: number, readonly g: number, readonly b: number, readonly a: number) {}
  static fromRgba(r: number, g: number, b: number, a: number): PremultipliedColorU8 { return new PremultipliedColorU8(clampByte(r), clampByte(g), clampByte(b), clampByte(a)); }
}

export interface PaintConfig { shader: Shader | null; blendMode: BlendMode; antiAlias: boolean; forceHqPipeline: boolean; colorspace: ColorSpace; }
export class PaintValue implements PaintConfig {
  shader: Shader | null = null; blendMode = BlendMode.SourceOver; antiAlias = true; forceHqPipeline = false; colorspace = ColorSpace.Linear;
  private readonly ck = new CanvasKit.Paint();
  setColorRgba8(r: number, g: number, b: number, a: number): void { this.ck.setColorInt((clampByte(a) << 24) | (clampByte(r) << 16) | (clampByte(g) << 8) | clampByte(b)); }
  getCanvasKit(): CK { this.ck.setBlendMode(ckBlend(this.blendMode)); this.ck.setAntiAlias(this.antiAlias); if (this.shader !== null) this.ck.setShader(this.shader.ck); return this.ck; }
}
export type Paint = PaintValue | PaintConfig;
export const Paint = { default: (): PaintValue => new PaintValue() };

export class GradientStop { private constructor(readonly position: number, readonly color: Color) {} static new(position: number, color: Color): GradientStop { return new GradientStop(position, color); } }
export class Shader { constructor(readonly ck: CK) {} }
export class LinearGradient extends Shader {
  static new(start: Point, end: Point, stops: readonly GradientStop[], spread: SpreadMode, t: Transform): Shader | null { const colors = stops.map(s => s.color.asFloat()), positions = stops.map(s => s.position); return new Shader(CanvasKit.Shader.MakeLinearGradient([start.x, start.y], [end.x, end.y], colors, positions, spread === SpreadMode.Repeat ? CanvasKit.TileMode.Repeat : CanvasKit.TileMode.Clamp, matrix(t))); }
}
export class RadialGradient extends Shader {
  static new(start: Point, startRadius: number, end: Point, endRadius: number, stops: readonly GradientStop[], spread: SpreadMode, t: Transform): Shader | null { const colors = stops.map(s => s.color.asFloat()), positions = stops.map(s => s.position); return new Shader(CanvasKit.Shader.MakeTwoPointConicalGradient([start.x, start.y], startRadius, [end.x, end.y], endRadius, colors, positions, spread === SpreadMode.Repeat ? CanvasKit.TileMode.Repeat : CanvasKit.TileMode.Clamp, matrix(t))); }
}
export class Pattern extends Shader { static new(image: CK, spread: SpreadMode, quality: FilterQuality, alpha: number, t: Transform): Shader | null { return new Shader(image.makeShaderOptions(spread === SpreadMode.Repeat ? CanvasKit.TileMode.Repeat : CanvasKit.TileMode.Clamp, spread === SpreadMode.Repeat ? CanvasKit.TileMode.Repeat : CanvasKit.TileMode.Clamp, quality === FilterQuality.Nearest ? CanvasKit.FilterMode.Nearest : CanvasKit.FilterMode.Linear, CanvasKit.MipmapMode.None, matrix(t))); } }

export class Stroke { width = 1; miterLimit = 4; lineCap = LineCap.Butt; lineJoin = LineJoin.Miter; dash: StrokeDash | null = null; static default(): Stroke { return new Stroke(); } }
export class StrokeDash { private constructor(readonly intervals: readonly number[], readonly phase: number) {} static new(intervals: readonly number[], phase: number): StrokeDash | null { return intervals.length > 0 ? new StrokeDash(intervals, phase) : null; } }
export interface PixmapPaint { opacity: number; blendMode: BlendMode; quality: FilterQuality }

export class Mask {
  private constructor(private readonly values: Uint8Array, readonly widthValue: number, readonly heightValue: number) {}
  static new(width: number, height: number): Mask | null { return width > 0 && height > 0 ? new Mask(new Uint8Array(width * height), width, height) : null; }
  data(): Uint8Array { return this.values; }
  dataMut(): Uint8Array { return this.values; }
  clone(): Mask { return new Mask(this.values.slice(), this.widthValue, this.heightValue); }
  fillPath(path: Path, rule: FillRule, antialias: boolean, transform: Transform): void { const surface = CanvasKit.MakeSurface(this.widthValue, this.heightValue); if (surface === null) return; const canvas = surface.getCanvas(), paint = new CanvasKit.Paint(); paint.setColorInt(0xffffffff); paint.setAntiAlias(antialias); canvas.save(); canvas.concat(matrix(transform)); canvas.drawPath(path.ck, paint); canvas.restore(); surface.flush(); const info = {width: this.widthValue, height: this.heightValue, colorType: CanvasKit.ColorType.RGBA_8888, alphaType: CanvasKit.AlphaType.Unpremul, colorSpace: CanvasKit.ColorSpace.SRGB}; const data = surface.makeImageSnapshot().readPixels(0, 0, info) as Uint8Array | null; if (data !== null) for (let i = 0; i < this.values.length; i++) this.values[i] = data[i * 4 + 3] ?? 0; surface.dispose(); void rule; }
  intersectPath(path: Path, rule: FillRule, antialias: boolean, transform: Transform): void { const before = this.values.slice(); this.fillPath(path, rule, antialias, transform); for (let i = 0; i < this.values.length; i++) this.values[i] = Math.min(before[i]!, this.values[i]!); }
}

export class Pixmap {
  private readonly surface: CK;
  private readonly values: PremultipliedColorU8[];
  private dirty = true;
  private constructor(readonly widthValue: number, readonly heightValue: number) { this.surface = CanvasKit.MakeSurface(widthValue, heightValue); if (this.surface === null) throw new Error('pixmap surface'); this.values = Array.from({length: widthValue * heightValue}, () => PremultipliedColorU8.TRANSPARENT); }
  static new(width: number, height: number): Pixmap | null { return width > 0 && height > 0 ? new Pixmap(width, height) : null; }
  width(): number { return this.widthValue; }
  height(): number { return this.heightValue; }
  pixelsMut(): PremultipliedColorU8[] { this.dirty = true; return this.values; }
  private upload(): void { if (!this.dirty) return; const bytes = new Uint8Array(this.values.length * 4); for (let i = 0; i < this.values.length; i++) { const p = this.values[i]!; bytes[i * 4] = p.r; bytes[i * 4 + 1] = p.g; bytes[i * 4 + 2] = p.b; bytes[i * 4 + 3] = p.a; } this.surface.getCanvas().writePixels(bytes, this.widthValue, this.heightValue, 0, 0, CanvasKit.AlphaType.Premul, CanvasKit.ColorType.RGBA_8888, CanvasKit.ColorSpace.SRGB); this.dirty = false; }
  data(): Uint8Array { this.upload(); this.surface.flush(); const info = {width: this.widthValue, height: this.heightValue, colorType: CanvasKit.ColorType.RGBA_8888, alphaType: CanvasKit.AlphaType.Unpremul, colorSpace: CanvasKit.ColorSpace.SRGB}, bytes = (this.surface.makeImageSnapshot().readPixels(0, 0, info) as Uint8Array | null) ?? new Uint8Array(this.widthValue * this.heightValue * 4); this.values.length = 0; for (let i = 0; i < this.widthValue * this.heightValue; i++) this.values.push(PremultipliedColorU8.fromRgba(bytes[i * 4]! * (bytes[i * 4 + 3]! ?? 0) / 255, bytes[i * 4 + 1]! * (bytes[i * 4 + 3]! ?? 0) / 255, bytes[i * 4 + 2]! * (bytes[i * 4 + 3]! ?? 0) / 255, bytes[i * 4 + 3]!)); return bytes; }
  asRef(): CK { this.upload(); this.surface.flush(); return this.surface.makeImageSnapshot(); }
  fill(color: Color): void { this.values.fill(PremultipliedColorU8.fromRgba(color.r * color.a / 255, color.g * color.a / 255, color.b * color.a / 255, color.a)); this.dirty = true; }
  fillPath(path: Path, paint: Paint | Record<string, any>, rule: FillRule, transform: Transform, mask: Mask | null): void { if (mask !== null) { const temp = Pixmap.new(this.widthValue, this.heightValue); if (temp !== null) { temp.fillPath(path, paint, rule, transform, null); this.composite(temp, mask); } return; } this.upload(); const p = canvasPaint(paint); const canvas = this.surface.getCanvas(); canvas.save(); canvas.concat(matrix(transform)); canvas.drawPath(path.ck, p); canvas.restore(); this.surface.flush(); }
  strokePath(path: Path, paint: Paint, stroke: Stroke, transform: Transform, mask: Mask | null): void { if (mask !== null) { const temp = Pixmap.new(this.widthValue, this.heightValue); if (temp !== null) { temp.strokePath(path, paint, stroke, transform, null); this.composite(temp, mask); } return; } this.upload(); const p = canvasPaint(paint); p.setStyle(CanvasKit.PaintStyle.Stroke); p.setStrokeWidth(stroke.width); p.setStrokeMiter(stroke.miterLimit); this.surface.getCanvas().save(); this.surface.getCanvas().concat(matrix(transform)); this.surface.getCanvas().drawPath(path.ck, p); this.surface.getCanvas().restore(); this.surface.flush(); }
  drawPixmap(_x: number, _y: number, image: CK, paint: PixmapPaint, transform: Transform, mask: Mask | null): void { if (mask !== null) { const temp = Pixmap.new(this.widthValue, this.heightValue); if (temp !== null) { temp.drawPixmap(_x, _y, image, paint, transform, null); this.composite(temp, mask); } return; } this.upload(); const p = Paint.default(); p.blendMode = paint.blendMode; p.antiAlias = paint.quality !== FilterQuality.Nearest; const canvas = this.surface.getCanvas(); canvas.save(); canvas.concat(matrix(transform)); canvas.drawImage(image, 0, 0, canvasPaint(p)); canvas.restore(); this.surface.flush(); }
  private composite(source: Pixmap, mask: Mask): void { const src = source.data(), dst = this.data(), coverage = mask.data(); for (let i = 0; i < this.widthValue * this.heightValue; i++) { const sa = Math.round((src[i * 4 + 3] ?? 0) * (coverage[i] ?? 0) / 255), da = dst[i * 4 + 3] ?? 0, outA = sa + Math.round(da * (255 - sa) / 255); if (outA === 0) { dst[i * 4] = 0; dst[i * 4 + 1] = 0; dst[i * 4 + 2] = 0; dst[i * 4 + 3] = 0; continue; } dst[i * 4] = Math.round(((src[i * 4] ?? 0) * sa + (dst[i * 4] ?? 0) * da * (255 - sa) / 255) / outA); dst[i * 4 + 1] = Math.round(((src[i * 4 + 1] ?? 0) * sa + (dst[i * 4 + 1] ?? 0) * da * (255 - sa) / 255) / outA); dst[i * 4 + 2] = Math.round(((src[i * 4 + 2] ?? 0) * sa + (dst[i * 4 + 2] ?? 0) * da * (255 - sa) / 255) / outA); dst[i * 4 + 3] = outA; } this.writeUnpremultiplied(dst); source.surface.dispose(); }
  private writeUnpremultiplied(bytes: Uint8Array): void { this.values.length = 0; for (let i = 0; i < this.widthValue * this.heightValue; i++) { const a = bytes[i * 4 + 3] ?? 0; this.values.push(PremultipliedColorU8.fromRgba((bytes[i * 4] ?? 0) * a / 255, (bytes[i * 4 + 1] ?? 0) * a / 255, (bytes[i * 4 + 2] ?? 0) * a / 255, a)); } this.dirty = true; this.upload(); }
}

function canvasPaint(paint: Paint | Record<string, any>): CK {
  const value = paint as unknown as {getCanvasKit?: () => CK};
  if (typeof value.getCanvasKit === 'function') return value.getCanvasKit();
  const owned = Paint.default() as PaintValue;
  Object.assign(owned, paint);
  return owned.getCanvasKit();
}

export const clone = <T,>(value: T): T => value;
export const fillPath = (path: Path, color: Color): void => { void path; void color; };
