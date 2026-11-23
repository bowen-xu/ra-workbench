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
 exportToMarkdown():string{return markdownExport(this.nodes,this.strictMarkdown,this.compactTables);}
 exportToDoclang():string{return doclangExport(this.nodes);}
 exportToJson():string{const chunks:Uint8Array[]=[];this.writeJsonPretty(chunk=>{chunks.push(chunk);});return Buffer.concat(chunks).toString('utf8');}exportToJsonValue():JsonValue{return toJson(this);}
 writeJson(writer:JsonWriter):void{writeJson(this,writer,false);}writeJsonPretty(writer:JsonWriter):void{writeJson(this,writer,true);}
}

function markdownEscape(value:string, strict:boolean):string{return strict?value.replaceAll('\\','\\\\').replaceAll('*','\\*').replaceAll('_','\\_'):value;}
function markdownNode(node:Node, strict:boolean, compact:boolean):string[] {
 switch(node.kind){
  case'pageInfo': return [];
  case'pageBreak': return ['---'];
  case'heading': return [`${'#'.repeat(Math.max(1,Math.min(6,node.level)))} ${markdownEscape(node.text,strict)}`];
  case'paragraph':case'caption':case'labeledText':case'textDump':case'listText':case'furnitureText':case'pageFurniture': return [markdownEscape(node.text,strict)];
  case'formula': return [`$$${node.latex}$$`];
  case'code': return [`${node.language===null?'```':`\`\`\`${node.language}`}\n${node.text}\n\`\`\``];
  case'checkboxItem': return [`- [${node.checked?'x':' '}] ${markdownEscape(node.text,strict)}`];
  case'listItem': return [`${'  '.repeat(Math.max(0,node.level))}- ${markdownEscape(node.text,strict)}`];
  case'group':case'pictureChildren': return node.children.flatMap(child=>markdownNode(child,strict,compact));
  case'located':case'prov':case'textProvenance':case'track':case'commented':case'doclangOnly': return markdownNode(node.inner,strict,compact);
  case'picture': return ['<!-- image -->',...(node.caption===null?[]:[markdownEscape(node.caption,strict)])];
  case'chart': return ['<!-- chart -->',...(node.caption===null?[]:[markdownEscape(node.caption,strict)])];
  case'table': return markdownTable(node.table, strict, compact);
  case'fieldRegion': return node.items.flatMap(item=>[item.key??'',item.value??''].filter(Boolean));
  case'keyValueGraph': return node.cells.map(cell=>markdownEscape(cell.text,strict));
  case'inlineGroup': return [markdownEscape(node.mdText,strict)];
 }
 return [];
}
function markdownCell(value:string,strict:boolean):string {
 return markdownEscape(value.replace(/\r?\n|\r/gu,' '),strict).replaceAll('|','&#124;');
}
function markdownTable(table:Table,strict:boolean,compact:boolean):string[] {
 const rows=table.rows, columns=Math.max(0,...rows.map(row=>row.length));
 if(rows.length===0||columns===0)return [];
 const escaped=(row:number):string[]=>Array.from({length:columns},(_,column)=>markdownCell(table.rows[row]?.[column]??'',strict));
 const headerCount=Math.min(rows.length,table.headerRowCount());
 const headerRows=Array.from({length:headerCount},(_,row)=>escaped(row));
 const header=Array.from({length:columns},(_,column)=>{const parts:string[]=[];for(const row of headerRows){const value=row[column]??'';if(value!==''&&parts.at(-1)!==value)parts.push(value);}return parts.join(' - ');});
 const body=Array.from({length:Math.max(0,rows.length-headerCount)},(_,index)=>escaped(index+headerCount).map(value=>value.trim()));
 if(compact){
  const row=(values:readonly string[])=>`| ${values.join(' | ')} |`;
  return [[row(header),row(Array.from({length:columns},()=>'-')),...body.map(row)].join('\n')];
 }
 const numeric=(value:string):boolean=>Number.isFinite(Number(value))||/^[+-]?(?:\d{1,3}(?:,\d{3})+)(?:\.\d*)?$/.test(value)||/^[+-]?\.\d+$/.test(value);
 const right=Array.from({length:columns},(_,column)=>{let any=false;for(const row of body){const value=row[column]?.trim()??'';if(value==='')continue;if(!numeric(value))return false;any=true;}return any;});
 const widths=Array.from({length:columns},(_,column)=>Math.max(...[...header.map(value=>[...value].length+2),...body.map(row=>[...(row[column]??'')].length),2]));
 const render=(values:readonly string[])=>`|${values.map((value,column)=>{const padding=' '.repeat(Math.max(0,widths[column]!-([...value].length)));const content=right[column]?padding+value:value+padding;return ` ${content} `;}).join('|')}|`;
 return [[render(header),`|${widths.map(width=>'-'.repeat(width+2)).join('|')}|`,...body.map(render)].join('\n')];
}
function markdownExport(nodes:readonly Node[],strict:boolean,compact:boolean):string{const blocks=nodes.flatMap(node=>markdownNode(node,strict,compact)).map(value=>value.trim()).filter(Boolean);return blocks.length===0?'':`${blocks.join('\n\n')}\n`;}
function xmlEscape(value:string):string{return value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');}
function locationLines(location:readonly number[],depth:number):string[]{return location.map(value=>`${'  '.repeat(depth)}<location value="${value}"/>`);}
function doclangNode(node:Node,depth:number,location:readonly number[]|null=null):string[] {
 const pad='  '.repeat(depth), emitText=(tag:string,text:string):string[]=>location===null?[`${pad}<${tag}>${xmlEscape(text)}</${tag}>`]:[`${pad}<${tag}>`,...locationLines(location,depth+1),...(text===''?[]:[`${'  '.repeat(depth+1)}${xmlEscape(text)}`]),`${pad}</${tag}>`];
 switch(node.kind){
  case'pageInfo':case'pageBreak': return [];
  case'heading': return emitText('heading',node.text);
  case'paragraph':case'caption':case'labeledText':case'listText':case'textDump':case'furnitureText':case'pageFurniture': return emitText('text',node.text);
  case'formula': return emitText('formula',node.latex);
  case'code': return emitText('code',node.text);
  case'checkboxItem': return emitText('text',node.text);
  case'listItem': return emitText('text',node.text);
  case'group':case'pictureChildren': return node.children.flatMap(child=>doclangNode(child,depth,location));
  case'located': return doclangNode(node.inner,depth,node.location);
  case'prov': return doclangNode(node.inner,depth,node.bbox);
  case'textProvenance': return node.fragments.length===0?doclangNode(node.inner,depth,location):doclangNode(node.inner,depth,node.fragments[0]!.bbox);
  case'track':case'commented':case'doclangOnly': return doclangNode(node.inner,depth,location);
  case'picture': return [`${pad}<picture/>`];
  case'chart': return [`${pad}<picture/>`];
  case'table': return [`${pad}<table/>`];
  case'fieldRegion': return [`${pad}<field_region/>`];
  case'keyValueGraph': return [`${pad}<key_value_region/>`];
  case'inlineGroup': return emitText('text',node.mdText);
 }
 return [];
}
function doclangExport(nodes:readonly Node[]):string{const lines=['<doclang version="0.7">',...nodes.flatMap(node=>doclangNode(node,1)),'</doclang>'];return lines.join('\n');}
