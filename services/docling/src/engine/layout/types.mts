// docling-pdf 2.45.7 layout.rs public model (MIT, Artem Kustikov).
import type {RgbImage} from '../../image-preprocessing.mts';
export {layoutLabels as LABELS} from '../../model-inference.mts';
export interface Region {label: string; score: number; l: number; t: number; r: number; b: number;}
export type LayoutSrc = {kind: 'pageImage' | 'raw'; image: RgbImage};
export function labelThreshold(label: string): number {
  return ['section_header', 'title', 'code', 'checkbox_selected', 'checkbox_unselected', 'form', 'key_value_region', 'document_index'].includes(label) ? Math.fround(0.45) : Math.fround(0.5);
}
