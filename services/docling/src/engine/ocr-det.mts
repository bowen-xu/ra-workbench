/** Complete original docling-pdf/ocr_det.rs owner (MIT © 2026 Artem Kustikov).
 * Fixed vendor c54f796 / upstream a90192c. Pixel/ORT acceptance remains separate. */
export {DetBox, LIMIT_SIDE_LEN, DEFAULT_MAX_SIDE, THRESH, BOX_THRESH, UNCLIP_RATIO} from './ocr-det/types.mts';
export type {Point, Quad} from './ocr-det/types.mts';
export {detInputSize, detInputSizeCapped, prepDetInput, resizeBilinear} from './ocr-det/preprocess.mts';
export {minAreaRect, orderCorners} from './ocr-det/geometry.mts';
export {dbBoxes, sortBoxes, uncoveredLines} from './ocr-det/postprocess.mts';
export {DetModel, resolveDetPath} from './ocr-det/session.mts';
