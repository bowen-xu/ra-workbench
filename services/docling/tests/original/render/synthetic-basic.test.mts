// First ten original synthetic renderer tests from render/mod.rs, MIT © 2026 Artem Kustikov.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {Document, PdfMeta, renderPageSized, dict, dictionary, name, int, real, bool, array, ints, ref, stream, synth, synthBytes, page, render, px, near, inkIn, RED, WHITE} from './synthetic-fixture.mts';
test('fills_land_in_the_docling_parse_frame', async () => {const img = await render(page(dict(), '1 0 0 rg 60 10 40 30 re f')); assert.deepEqual([img.width, img.height], [200, 100]); assert.deepEqual(px(img, 80, 75), RED); assert.deepEqual(px(img, 61, 61), RED); assert.deepEqual(px(img, 80, 55), WHITE); assert.deepEqual(px(img, 105, 75), WHITE); assert.deepEqual(px(img, 5, 5), WHITE);});
test('crop_box_is_the_canvas', async () => {const bytes = synth(Document.withVersion('1.5'), [0, 0, 200, 100], dict({CropBox: ints([50, 0, 150, 100])}), dict(), '1 0 0 rg 60 10 40 30 re f'), img = await render(bytes); assert.deepEqual([img.width, img.height], [100, 100]); assert.deepEqual(px(img, 30, 75), RED); assert.deepEqual(px(img, 5, 75), WHITE); assert.deepEqual(px(img, 55, 75), WHITE);});
test('rotate_transposes_the_canvas', async () => {
  const bytes = synth(Document.withVersion('1.5'), [0, 0, 200, 100], dict({Rotate: int(90)}), dict(), '1 0 0 rg 0 0 40 20 re f'), img = await render(bytes); assert.deepEqual([img.width, img.height], [100, 200]); assert.deepEqual(px(img, 10, 20), RED); assert.deepEqual(px(img, 10, 45), WHITE); assert.deepEqual(px(img, 90, 190), WHITE);
  const meta = await PdfMeta.open(bytes); assert.ok(meta !== null); const sized = renderPageSized(meta, 0, 50, 100); assert.ok(sized !== null); assert.deepEqual([sized.width, sized.height], [50, 100]); assert.deepEqual(px(sized, 5, 10), RED);
});
test('hairline_strokes_are_one_pixel_wide', async () => {
  let img = await render(page(dict(), '0 w 10 50.5 m 190 50.5 l S')); assert.ok(inkIn(img, 100, 49, 101, 51) >= 1); assert.equal(inkIn(img, 100, 40, 101, 48), 0); assert.equal(inkIn(img, 100, 52, 101, 60), 0);
  img = await render(page(dict(), '4 w 10 50 m 190 50 l S')); assert.ok(inkIn(img, 100, 44, 101, 56) >= 4); assert.equal(inkIn(img, 100, 40, 101, 47), 0);
});
test('constant_alpha_blends_over_white', async () => {const resources = dict({ExtGState: dictionary({GS: dictionary({ca: real(0.5), CA: real(0.25)})})}), img = await render(page(resources, '/GS gs 0 g 20 20 160 60 re f')), p = px(img, 100, 50); assert.ok(near(p, [128, 128, 128], 2), `${p}`);});
test('rect_clip_cuts_the_fill', async () => {const img = await render(page(dict(), 'q 0 0 100 100 re W n 0 0 1 rg 0 0 200 100 re f Q 0 0 200 10 re f')); assert.deepEqual(px(img, 50, 50), [0, 0, 255]); assert.deepEqual(px(img, 150, 50), WHITE); assert.deepEqual(px(img, 150, 95), [0, 0, 0]);});
test('shape_clip_follows_the_path', async () => {const img = await render(page(dict(), 'q 0 0 m 200 0 l 100 100 l h W n 0 1 0 rg 0 0 200 100 re f Q')); assert.deepEqual(px(img, 100, 50), [0, 255, 0]); assert.deepEqual(px(img, 100, 90), [0, 255, 0]); assert.deepEqual(px(img, 5, 5), WHITE); assert.deepEqual(px(img, 195, 5), WHITE);});
test('image_xobject_is_blitted_with_its_orientation', async () => {
  const data = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0]), doc = Document.withVersion('1.5'), im = doc.addObject(stream(dict({Type: name('XObject'), Subtype: name('Image'), Width: int(2), Height: int(2), BitsPerComponent: int(8), ColorSpace: name('DeviceRGB')}), data));
  const bytes = synth(doc, [0, 0, 200, 100], dict(), dict({XObject: dictionary({Im0: ref(im)})}), 'q 200 0 0 100 0 0 cm /Im0 Do Q'), img = await render(bytes);
  assert.ok(near(px(img, 50, 25), RED, 6)); assert.ok(near(px(img, 150, 25), [0, 255, 0], 6)); assert.ok(near(px(img, 50, 75), [0, 0, 255], 6)); assert.ok(near(px(img, 150, 75), [0, 0, 0], 6));
});
test('inline_image_and_stencil_mask', async () => {
  const content = Buffer.concat([Buffer.from('q 100 0 0 100 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID '), Buffer.from([0x80]), Buffer.from(' EI Q q 1 0 0 rg 100 0 0 100 100 0 cm BI /W 2 /H 1 /IM true /D [0 1] ID '), Buffer.from([0x40]), Buffer.from(' EI Q')]);
  const bytes = synthBytes(Document.withVersion('1.5'), [0, 0, 200, 100], dict(), dict(), content), img = await render(bytes); assert.ok(near(px(img, 50, 50), [128, 128, 128], 1)); assert.deepEqual(px(img, 125, 50), RED); assert.deepEqual(px(img, 175, 50), WHITE);
});
test('axial_shading_interpolates', async () => {
  const shading = () => dictionary({ShadingType: int(2), ColorSpace: name('DeviceGray'), Coords: ints([0, 0, 200, 0]), Function: dictionary({FunctionType: int(2), Domain: ints([0, 1]), C0: ints([0]), C1: ints([1]), N: int(1)})});
  const first = shading(); assert.ok(first.kind === 'dictionary'); let resources = dict({Shading: dictionary({Sh: {kind: 'dictionary', value: new Map([...first.value, ['Extend', array([bool(true), bool(true)])]])}})}), img = await render(page(resources, '/Sh sh'));
  assert.ok(px(img, 5, 50)[0] < 40); assert.ok(px(img, 195, 50)[0] > 215); assert.ok(near(px(img, 100, 50), [128, 128, 128], 12));
  resources = dict({Pattern: dictionary({P: dictionary({PatternType: int(2), Shading: shading()})})}); img = await render(page(resources, '/Pattern cs /P scn 0 0 100 100 re f')); assert.ok(px(img, 5, 50)[0] < 40); assert.ok(near(px(img, 50, 50), [64, 64, 64], 12)); assert.deepEqual(px(img, 150, 50), WHITE);
});
