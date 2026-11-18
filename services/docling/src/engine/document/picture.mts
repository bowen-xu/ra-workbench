/** Original document.rs picture metadata/image APIs, MIT © 2026 Artem Kustikov. */
import {f32,f32Max,f32Round,f32ToU32} from './f32.mts';
export class PictureDescription {static readonly ALT_TEXT='alt_text';constructor(public text:string,public provenance:string){}static altText(text:string):PictureDescription{return new PictureDescription(text,this.ALT_TEXT);}isAltText():boolean{return this.provenance===PictureDescription.ALT_TEXT;}}
export class PictureImage {
 static readonly DEFAULT_DPI=72;
 constructor(public mimetype:string,public width:number,public height:number,public data:Uint8Array,public dpi=PictureImage.DEFAULT_DPI){}
 static dpiForScale(scale:number):number{return f32ToU32(f32Max(f32Round(f32(72*f32(scale))),1));}
 dataUri():string{return `data:${this.mimetype};base64,${Buffer.from(this.data).toString('base64')}`;}
}
