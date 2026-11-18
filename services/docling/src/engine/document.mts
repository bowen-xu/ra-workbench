import type {PictureImage,PictureDescription} from './document/picture.mts';
export {PictureImage,PictureDescription} from './document/picture.mts';
import type {Table} from './document/table.mts';
export {Table,TableStructure} from './document/table.mts';
export type {TableCell} from './document/table.mts';
/** Port of docling-core/document.rs at a90192c plus Research Assistant's
 * TextProvenance patch, fixed Workbench c54f796. MIT © 2026 Artem Kustikov.
 * See services/docling/THIRD_PARTY_NOTICES.md. */
import {DocumentMetadata, MetadataOutput} from './metadata.mts';
import type {ConfidenceReport} from './confidence.mts';
import type {ItemTree, TreeProv, TreeTrack} from './tree.mts';
import {toJson, writeJson, type JsonWriter} from './json.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export type Box4 = [number, number, number, number];
export type Script = 'baseline' | 'sub' | 'super';
export type ContentLayer = 'furniture' | 'notes' | 'invisible';
export type CaptionParent = 'body' | 'container' | 'containerAfter' | 'item';
export type ImageMode = 'placeholder' | 'embedded' | 'referenced';
export type Node =
 | {kind:'heading';level:number;text:string}
 | {kind:'paragraph';text:string}
 | {kind:'checkboxItem';checked:boolean;text:string}
 | {kind:'listItem';ordered:boolean;number:bigint;firstInList:boolean;text:string;level:number;marker:string|null;location:Box4|null;dclx:ListItemDclx|null;href:string|null;layer:ContentLayer|null}
 | {kind:'code';language:string|null;text:string;orig:string|null;pretty:string|null}
 | {kind:'table';table:Table}
 | {kind:'picture';caption:string|null;captionHref:string|null;image:PictureImage|null;classification:PictureClass[]|null;description:PictureDescription|null;captionParent:CaptionParent;captionLocation:Box4|null}
 | {kind:'formula';latex:string;orig:string;location:Box4|null}
 | {kind:'caption';text:string;href:string|null}
 | {kind:'labeledText';label:string;text:string;href:string|null}
 | {kind:'chart';chartKind:string;table:Table;caption:string|null;location:Box4|null}
 | {kind:'group';label:string;name:string|null;layer:ContentLayer|null;children:Node[]}
 | {kind:'fieldRegion';items:FieldItem[]}
 | {kind:'keyValueGraph';cells:GraphCell[];links:GraphLink[]}
 | {kind:'inlineGroup';unwrapped:boolean;runs:InlineRun[];mdText:string}
 | {kind:'furniture';layer:ContentLayer;inner:Node}
 | {kind:'commentSection';name:string;text:string;refsNoteText:boolean;grouped:boolean}
 | {kind:'commented';comments:number[];inner:Node}
 | {kind:'track';track:TreeTrack;cue:string;inner:Node}
 | {kind:'located';location:Box4;inner:Node}
 | {kind:'prov';pageNo:number;bbox:Box4;charspan:[number,number];seq:number|null;inner:Node}
 | {kind:'textProvenance';fragments:TreeProv[];inner:Node}
 | {kind:'pageFurniture';footer:boolean;location:Box4;text:string}
 | {kind:'furnitureText';label:string;text:string}
 | {kind:'pictureChildren';children:Node[]}
 | {kind:'pageBreak'}
 | {kind:'listText';level:number;text:string;glue:boolean}
 | {kind:'pageInfo';pageNo:number;width:number;height:number}
 | {kind:'doclangOnly';inner:Node}
 | {kind:'textDump';text:string};
export class ContentLayers {
 constructor(public body=true,public furniture=false,public notes=false,public invisible=false){}
 static get BODY():ContentLayers{return new ContentLayers();}
 static get ALL():ContentLayers{return new ContentLayers(true,true,true,true);}
 static get NONE():ContentLayers{return new ContentLayers(false,false,false,false);}
 with(layer:ContentLayer):ContentLayers{const copy=new ContentLayers(this.body,this.furniture,this.notes,this.invisible);copy[layer]=true;return copy;}
 withBody():ContentLayers{return new ContentLayers(true,this.furniture,this.notes,this.invisible);}
 contains(layer:ContentLayer|null):boolean{return layer===null?this.body:this[layer];}
 containsName(name:string):boolean{return name==='body'?this.body:name==='furniture'?this.furniture:name==='notes'?this.notes:name==='invisible'?this.invisible:false;}
 static parseList(list:string):ContentLayers{let set=ContentLayers.NONE;for(const name of list.split(',').map(value=>value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,'')).filter(Boolean)){switch(name){case'body':set.body=true;break;case'furniture':set.furniture=true;break;case'notes':set.notes=true;break;case'invisible':set.invisible=true;break;case'background':break;case'all':set=ContentLayers.ALL;break;default:throw new Error(`unknown content layer \`${name}\` (expected body, furniture, notes, invisible or all)`);}}return set;}
}
export class HtmlExportOptions {imageMode:ImageMode='placeholder';artifactsDir='artifacts';layers=ContentLayers.BODY;}
export class MarkdownExportOptions {
 imageMode:ImageMode='placeholder';artifactsDir='artifacts';layers=ContentLayers.BODY;traversePictures=false;escapeHtml=true;escapeUnderscores=true;imagePlaceholder='<!-- image -->';plainText=false;
 static plainText():MarkdownExportOptions{const options=new MarkdownExportOptions();options.escapeHtml=false;options.escapeUnderscores=false;options.imagePlaceholder='';options.plainText=true;return options;}
}
export class InlineRun {text='';bold=false;italic=false;underline=false;strike=false;script:Script='baseline';code=false;formula=false;
 isPlain():boolean{return !this.bold&&!this.italic&&!this.underline&&!this.strike&&!this.code&&!this.formula&&this.script==='baseline';}}
export class ListItemDclx {ordered=false;marker:string|null=null;text='';runs:InlineRun[]=[];}
export function labeledAsParagraph(node:Node):Node{return node.kind==='labeledText'?{kind:'paragraph',text:node.href===null?node.text:`[${node.text}](${node.href})`}:node;}
export function inlineParagraphNode(mdText:string,runs:InlineRun[],unwrapped:boolean):Node{const singlePlain=runs.length<=1&&(runs[0]?.isPlain()??true);return singlePlain?{kind:'paragraph',text:mdText}:{kind:'inlineGroup',unwrapped:unwrapped&&runs.length>=2,runs,mdText};}
export class FieldItem {marker:string|null=null;key:string|null=null;value:string|null=null;valueKind:string|null=null;}
export interface GraphCell {label:string;cellId:number;text:string;orig:string}
export interface GraphLink {label:string;sourceCellId:number;targetCellId:number}
export interface PictureClass {className:string;confidence:number}
export class DoclingDocument {
 nodes:Node[]=[];strictMarkdown=false;compactTables=false;pictureAltText=false;metadata=new DocumentMetadata();metadataOutput:MetadataOutput='none';pageBreakPlaceholder:string|null=null;links:[string,string][]=[];confidence:ConfidenceReport|null=null;tree:ItemTree|null=null;pageImages=new Map<number,PictureImage>();
 constructor(public name:string){}
 *tables():IterableIterator<Table>{function unwrap(node:Node):Table|null{switch(node.kind){case'table':return node.table;case'located':case'prov':case'textProvenance':case'track':return unwrap(node.inner);default:return null;}}for(const node of this.nodes){const table=unwrap(node);if(table!==null)yield table;}}
 tablesMut():IterableIterator<Table>{return this.tables();}
 push(node:Node):void{this.nodes.push(node);}
 forEachPictureMut(callback:(node:Extract<Node,{kind:'picture'}>)=>void):void{function walk(nodes:Node[]):void{for(const node of nodes)switch(node.kind){case'picture':callback(node);break;case'group':case'pictureChildren':walk(node.children);break;case'located':case'prov':case'textProvenance':case'track':case'furniture':case'commented':case'doclangOnly':walk([node.inner]);break;case'table':for(const row of node.table.cellBlocks??[])for(const cell of row)walk(cell);break;}}walk(this.nodes);}
 addHeading(level:number,text:string):void{this.push({kind:'heading',level,text});}addParagraph(text:string):void{this.push({kind:'paragraph',text});}
 exportToJson():string{const chunks:Uint8Array[]=[];this.writeJsonPretty(chunk=>{chunks.push(chunk);});return Buffer.concat(chunks).toString('utf8');}exportToJsonValue():JsonValue{return toJson(this);}
 writeJson(writer:JsonWriter):void{writeJson(this,writer,false);}writeJsonPretty(writer:JsonWriter):void{writeJson(this,writer,true);}
}
