/** Original docling-pdf/ocr_prep.rs pure recognition records (MIT). */
import type{RgbImage}from'../../image-preprocessing.mts';
export const REC_HEIGHT=48;
export const REC_BATCH=16;
export interface PrepLine{w:number;data:Float32Array}
export type LineBox=[number,number,number,number];
export type LineSrc={kind:'crop';image:RgbImage}|{kind:'prepared';line:PrepLine};
