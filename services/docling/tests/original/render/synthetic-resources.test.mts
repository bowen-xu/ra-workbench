// Remaining nine original render/mod.rs synthetic tests, MIT; no substitute renderer.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {styleFor, face} from '../../../src/engine/render/font/fallback.mts';
import {Document, PdfMeta, Renderer, renderPageSized, dict, dictionary, name, int, real, array, ints, ref, stream, synth, page, render, px, near, inkIn, jpxFixture, RED, WHITE} from './synthetic-fixture.mts';
test('tiling_pattern_repeats_its_cell', async () => {
  const doc = Document.withVersion('1.5'), pat = doc.addObject(stream(dict({PatternType: int(1), PaintType: int(1), TilingType: int(1), BBox: ints([0, 0, 20, 20]), XStep: int(20), YStep: int(20), Resources: dictionary()}), '0 g 0 0 10 10 re f'));
  const img = await render(synth(doc, [0, 0, 200, 100], dict(), dict({Pattern: dictionary({P: ref(pat)})}), '/Pattern cs /P scn 0 0 200 100 re f')), inked = inkIn(img, 0, 0, 200, 100); assert.ok(inked >= 4000 && inked <= 6500, `${inked}`); assert.deepEqual(px(img, 5, 95), [0, 0, 0]); assert.deepEqual(px(img, 15, 85), WHITE);
});
test('form_xobject_matrix_and_bbox', async () => {
  const doc = Document.withVersion('1.5'), fx = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Form'), BBox: ints([0, 0, 50, 50]), Matrix: ints([1, 0, 0, 1, 100, 0])}), '1 0 0 rg -500 -500 1000 1000 re f'));
  const img = await render(synth(doc, [0, 0, 200, 100], dict(), dict({XObject: dictionary({Fx: ref(fx)})}), '/Fx Do')); assert.deepEqual(px(img, 125, 75), RED); assert.deepEqual(px(img, 75, 75), WHITE); assert.deepEqual(px(img, 125, 25), WHITE); assert.deepEqual(px(img, 175, 75), WHITE);
});
test('transparency_group_alpha_reaches_its_contents', async () => {
  const doc = Document.withVersion('1.5'), fx = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Form'), BBox: ints([0, 0, 200, 100]), Group: dictionary({S: name('Transparency'), CS: name('DeviceRGB')})}), '0 g 0 0 200 100 re f'));
  const img = await render(synth(doc, [0, 0, 200, 100], dict(), dict({XObject: dictionary({Fx: ref(fx)}), ExtGState: dictionary({GS: dictionary({ca: real(0.5)})})}), '/GS gs /Fx Do')); assert.ok(near(px(img, 100, 50), [128, 128, 128], 2));
});
test('widgets_draw_their_appearance_unless_hidden', async () => {
  const doc = Document.withVersion('1.5'), ap = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Form'), BBox: ints([0, 0, 10, 10])}), '1 0 0 rg 0 0 10 10 re f'));
  const widget = (x0: number, flags: number, subtype: string) => dictionary({Type: name('Annot'), Subtype: name(subtype), F: int(flags), Rect: ints([x0, 20, x0 + 40, 60]), AP: dictionary({N: ref(ap)})});
  const img = await render(synth(doc, [0, 0, 200, 100], dict({Annots: array([widget(10, 4, 'Widget'), widget(60, 2, 'Widget'), widget(110, 4, 'Square')])}), dict(), ''));
  assert.deepEqual(px(img, 30, 60), RED); assert.deepEqual(px(img, 12, 42), RED); assert.deepEqual(px(img, 48, 78), RED); assert.deepEqual(px(img, 30, 30), WHITE); assert.deepEqual(px(img, 80, 60), WHITE); assert.deepEqual(px(img, 130, 60), WHITE);
});
test('text_paints_glyphs_from_a_fallback_face', async () => {
  const style = styleFor('Helvetica', null, null); if (face(style) === null) {console.error('no fallback fonts on this host — skipping'); return;} // Original optional-host-font branch, not a new skip.
  const resources = dict({Font: dictionary({F1: dictionary({Type: name('Font'), Subtype: name('Type1'), BaseFont: name('Helvetica')})})}); let img = await render(page(resources, 'BT /F1 40 Tf 20 30 Td (HELLO) Tj ET'));
  assert.ok(inkIn(img, 20, 40, 160, 70) > 200); assert.equal(inkIn(img, 0, 0, 200, 35), 0); assert.equal(inkIn(img, 0, 75, 200, 100), 0);
  img = await render(page(resources, 'BT 3 Tr /F1 40 Tf 20 30 Td (HELLO) Tj ET')); assert.equal(inkIn(img, 0, 0, 200, 100), 0);
  const wide = await render(page(resources, 'BT /F1 40 Tf 20 30 Td (HHHH) Tj ET')), narrow = await render(page(resources, 'BT /F1 40 Tf 50 Tz 20 30 Td (HHHH) Tj ET'));
  const right = (image: typeof img): number => {for (let x = 199; x >= 0; x--) if (inkIn(image, x, 0, x + 1, 100) > 0) return x; throw new Error('original rightmost ink unwrap');}; assert.ok(right(wide) > right(narrow) + 30);
});
test('type3_glyphs_run_their_procedures', async () => {
  const doc = Document.withVersion('1.5'), square = doc.addObject(stream(dict(), '1000 0 0 0 750 750 d1 0 0 750 750 re f'));
  const font = doc.addObject(dictionary({Type: name('Font'), Subtype: name('Type3'), FontBBox: ints([0, 0, 750, 750]), FontMatrix: array([0.001, 0, 0, 0.001, 0, 0].map(real)), CharProcs: dictionary({square: ref(square)}), Encoding: dictionary({Type: name('Encoding'), Differences: array([int(97), name('square')])}), FirstChar: int(97), LastChar: int(97), Widths: ints([1000]), Resources: dictionary()}));
  const img = await render(synth(doc, [0, 0, 200, 100], dict(), dict({Font: dictionary({F1: ref(font)})}), 'BT /F1 40 Tf 20 20 Td 0 0 1 rg (aa) Tj ET')); assert.deepEqual(px(img, 35, 65), [0, 0, 255]); assert.deepEqual(px(img, 75, 65), [0, 0, 255]); assert.deepEqual(px(img, 55, 65), WHITE); assert.deepEqual(px(img, 105, 65), WHITE); assert.deepEqual(px(img, 35, 45), WHITE);
});
test('cmyk_follows_the_docling_parse_model', async () => {const img = await render(page(dict(), '0 0 0 1 k 0 0 200 100 re f')); assert.deepEqual(px(img, 100, 50), [35, 31, 32]);});
test('a_renderer_reuses_its_caches_across_renders', async () => {
  const data = Uint8Array.from({length: 64 * 64 * 3}, (_, i) => i % 251), doc = Document.withVersion('1.5'), im = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Image'), Width: int(64), Height: int(64), BitsPerComponent: int(8), ColorSpace: name('DeviceRGB')}), data));
  const bytes = synth(doc, [0, 0, 200, 100], dict(), dict({XObject: dictionary({Im0: ref(im)})}), 'q 100 0 0 50 50 25 cm /Im0 Do Q q 20 0 0 20 0 0 cm /Im0 Do Q'), meta = await PdfMeta.open(bytes); assert.ok(meta !== null); const renderer = Renderer.new(meta), a1 = renderer.render(0, 200, 100), a2 = renderer.render(0, 400, 200), a3 = renderer.render(0, 200, 100); assert.ok(a1 !== null && a2 !== null && a3 !== null);
  const one = renderPageSized(meta, 0, 200, 100), two = renderPageSized(meta, 0, 400, 200); assert.ok(one !== null && two !== null); assert.deepEqual(a1.data, one.data); assert.deepEqual(a2.data, two.data); assert.deepEqual(a1.data, a3.data);
});
test('jpx_image_renders_its_pixels', async () => {
  const jp2 = jpxFixture('gray_12x9.jp2'), doc = Document.withVersion('1.5'), im = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Image'), Width: int(12), Height: int(9), ColorSpace: name('DeviceGray'), BitsPerComponent: int(8), Filter: name('JPXDecode')}), jp2));
  const img = await render(synth(doc, [0, 0, 200, 100], dict(), dict({XObject: dictionary({Im0: ref(im)})}), 'q 120 0 0 90 40 5 cm /Im0 Do Q')), left = px(img, 45, 50), right = px(img, 155, 50); assert.ok(left[0] < 40 && left.every(value => value === left[0]), `left pixel ${left}`); assert.ok(right[0] > 215 && right.every(value => value === right[0]), `right pixel ${right}`); assert.deepEqual(px(img, 20, 50), WHITE, 'outside the image stays white');
  const rgba = jpxFixture('rgba_8x6.jp2'); for (const [smaskInData, transparentLeft] of [[0, false], [1, true]] as const) {
    const doc = Document.withVersion('1.5'), im = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Image'), Width: int(8), Height: int(6), ColorSpace: name('DeviceRGB'), BitsPerComponent: int(8), Filter: name('JPXDecode'), SMaskInData: int(smaskInData)}), Buffer.from(rgba)));
    const img = await render(synth(doc, [0, 0, 200, 100], dict(), dict({XObject: dictionary({Im0: ref(im)})}), 'q 160 0 0 60 20 20 cm /Im0 Do Q')), p = px(img, 30, 50); if (transparentLeft) assert.ok(near(p, WHITE, 3), `SMaskInData ${smaskInData}: ${p}`); else assert.ok(!p.every((value, index) => value === WHITE[index]) && p[2] > 100, `SMaskInData ${smaskInData}: ${p}`);
  }
});
