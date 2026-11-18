/** Original tf_core.rs constants and predicted-cell record (MIT). */
export const SIDE=448;
export const MEAN=Float32Array.from([0.94247851,0.94254675,0.94292611]);
export const STD=Float32Array.from([0.17910956,0.17940403,0.17931663]);
export const MAX_STEPS=1024,MAX_ROW_TAGS=256,EMBED_DIM=512;
export const START=2n,END=3n,ECEL=4n,FCEL=5n,LCEL=6n,UCEL=7n,XCEL=8n,NL=9n,CHED=10n,RHED=11n,SROW=12n;
export const CELL_TAGS:readonly bigint[]=[FCEL,ECEL,XCEL,CHED,RHED,SROW];
export interface TableCell{row:number;col:number;colspan:number;rowspan:number;tag:bigint;class:bigint;cx:number;cy:number;w:number;h:number}
