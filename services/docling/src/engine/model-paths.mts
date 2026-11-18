// Original docling-pdf/lib.rs model selection/inventory, without model loads.
import {statSync,existsSync} from 'node:fs';
import {flag,nonempty} from './env.mts';
import {resolveAsset} from './assets.mts';
import {resolvedPaths} from './tableformer/paths.mts';
import {resolveRecPair} from './ocr.mts';
import {resolveClsPath} from './ocr-cls.mts';
import {OcrLang} from './ocr/types.mts';
import {ModelContext} from './model-context.mts';
import {prefersFp32} from './platform/onnx-provider.mts';
export {resolveAsset} from './assets.mts';
export function fp32Forced():boolean{return flag('DOCLING_RS_FP32');}
export function preferFp32():boolean{return fp32Forced()||prefersFp32();}
export function modelPath(key:string,fp32Default:string,int8Default:string):string{
  const override=nonempty(key);if(override)return override;
  if(!preferFp32()){const path=resolveAsset(int8Default);if(existsSync(path))return path;}return resolveAsset(fp32Default);
}
export interface ModelEntry {stage:string;path:string;found:boolean;bytes:bigint}
function entry(stage:string,path:string):ModelEntry{try{const metadata=statSync(path,{bigint:true});return{stage,path,found:true,bytes:metadata.size};}catch{return{stage,path,found:false,bytes:0n};}}
export function modelInventory(context:ModelContext):ModelEntry[]{
  const[enc,dec,bbx]=resolvedPaths(context),[rec,dict]=resolveRecPair(context,OcrLang.fromEnv()),pdfium=nonempty('PDFIUM_DYNAMIC_LIB_PATH')??resolveAsset('.pdfium/lib');
  return[entry('layout',modelPath('DOCLING_LAYOUT_ONNX','.models/layout_heron.onnx','.models/layout_heron_int8.onnx')),entry('tableformer.encoder',enc),entry('tableformer.decoder',dec),entry('tableformer.bbox',bbx),entry('ocr.rec',rec),entry('ocr.dict',dict),entry('ocr.textline_ori',resolveClsPath(context)),entry('pdfium',pdfium)];
}
