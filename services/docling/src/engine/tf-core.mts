/** Full ONNX-free original docling-pdf/tf_core.rs state and OTSL geometry.
 * MIT © 2026 Artem Kustikov, fixed vendor c54f796 / upstream a90192c. */
import type{Box4}from'./document.mts';
import{f32,f32Min}from'./document/f32.mts';
import{START,END,FCEL,ECEL,LCEL,UCEL,XCEL,NL,CHED,RHED,SROW,CELL_TAGS,MAX_ROW_TAGS,type TableCell}from'./tf-core/types.mts';
export * from './tf-core/types.mts';
export{preprocessInput}from'./tf-core/preprocess.mts';
export{tableRows}from'./tf-core/matching.mts';
export type{TableGrid}from'./assembly/tables.mts';
export function correct(raw:bigint,previousUp:boolean):bigint{let tag=raw;if(tag===XCEL)tag=LCEL;if(previousUp&&tag===LCEL)tag=FCEL;return tag;}
export class BboxBook{
 tags:bigint[]=[];otsl:bigint[]=[];hiddens:number[]=[];n=0;merge=new Map<number,bigint>();private previousUp=false;private skip=false;private firstLeft=false;private boxIndex=0;private currentBoxIndex=0;private rowLength=0;
 constructor(initialize=true){if(initialize){this.tags=[START];this.skip=true;this.firstLeft=true;}}
 static new():BboxBook{return new BboxBook();}static default():BboxBook{return new BboxBook(false);}
 step(raw:bigint,hidden:ReadonlyArray<number>|Float32Array):boolean{const tag=correct(raw,this.previousUp);if(tag===END)return false;if(!this.skip&&[FCEL,ECEL,CHED,RHED,SROW,NL,UCEL].includes(tag)){for(const value of hidden)this.hiddens.push(value);this.n++;if(!this.firstLeft)this.merge.set(this.currentBoxIndex,BigInt(this.boxIndex));this.boxIndex++;}if(tag!==LCEL)this.firstLeft=true;else if(this.firstLeft){for(const value of hidden)this.hiddens.push(value);this.n++;this.firstLeft=false;this.currentBoxIndex=this.boxIndex;this.merge.set(this.currentBoxIndex,-1n);this.boxIndex++;}this.skip=[NL,UCEL,XCEL].includes(tag);this.previousUp=tag===UCEL;this.otsl.push(tag);this.tags.push(tag);this.rowLength=tag===NL?0:this.rowLength+1;return this.rowLength<MAX_ROW_TAGS;}
 runaway():boolean{return this.rowLength>=MAX_ROW_TAGS;}
}
function mergeBboxes(a:Box4,b:Box4):Box4{const width=f32(f32(b[0]+f32(b[2]/2))-f32(a[0]-f32(a[2]/2))),height=f32(f32(b[1]+f32(b[3]/2))-f32(a[1]-f32(a[3]/2))),left=f32(a[0]-f32(a[2]/2)),top=f32Min(f32(b[1]-f32(b[3]/2)),f32(a[1]-f32(a[3]/2)));return[f32(left+f32(width/2)),f32(top+f32(height/2)),width,height];}
export function mergeSpans(boxes:readonly Box4[],classes:readonly bigint[],merge:ReadonlyMap<number,bigint>):[Box4[],bigint[]]{const skip=new Set([...merge.values()].filter(value=>value>=0n));const out:Box4[]=[],outClasses:bigint[]=[];for(const[index,box]of boxes.entries()){const cellClass=classes[index]??2n,partner=merge.get(index);if(partner!==undefined){const last=boxes.length-1,chosen=partner<0n||partner>BigInt(last)?last:Number(partner),other=boxes[chosen];if(other===undefined)throw new RangeError('span merge partner');out.push(mergeBboxes(box,other));outClasses.push(cellClass);}else if(!skip.has(BigInt(index))){out.push([...box]);outClasses.push(cellClass);}}return[out,outClasses];}
export function buildTableCells(otsl:readonly bigint[],boxes:readonly Box4[],classes:readonly bigint[]):TableCell[]{const grid:bigint[][]=[[]];for(const tag of otsl)if(tag===NL)grid.push([]);else grid.at(-1)!.push(tag);const cells:TableCell[]=[];let id=0;for(const[row,tags]of grid.entries())for(const[col,tag]of tags.entries()){if(!CELL_TAGS.includes(tag))continue;let colspan=1,rowspan=1;while(col+colspan<tags.length&&[LCEL,XCEL].includes(tags[col+colspan]??-1n))colspan++;while(row+rowspan<grid.length&&[UCEL,XCEL].includes(grid[row+rowspan]?.[col]??-1n))rowspan++;const box=boxes[id]??[0,0,0,0],cellClass=classes[id]??2n;cells.push({row,col,colspan,rowspan,tag,class:cellClass,cx:box[0],cy:box[1],w:box[2],h:box[3]});id++;}return cells;}
const floatBits=new DataView(new ArrayBuffer(4));
function totalCompare(left:number,right:number):number{floatBits.setFloat32(0,left,false);const l=floatBits.getInt32(0,false);floatBits.setFloat32(0,right,false);const r=floatBits.getInt32(0,false);const a=l^(l<0?0x7fff_ffff:0),b=r^(r<0?0x7fff_ffff:0);return a<b?-1:a>b?1:0;}
export function argmax(values:Float32Array|ReadonlyArray<number>):number{let best=0;for(let index=0;index<values.length;index++)if(totalCompare(values[index]!,values[best]!)>=0)best=index;return best;}
