// Original docling-core/src/assets.rs::resolve, with Node's executable path.
import {existsSync,realpathSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {nonempty} from './env.mts';
export function resolveAsset(rel:string):string{
  if(existsSync(rel))return rel;
  if(rel.startsWith('.models/')){const dir=nonempty('DOCLING_RS_MODELS_DIR');if(dir){const p=join(dir,rel.slice(8));if(existsSync(p))return p;}}
  let directory:string;try{directory=dirname(realpathSync(process.execPath));}catch{return rel;}
  for(const base of [directory,dirname(directory)]){const p=join(base,rel);if(existsSync(p))return p;}
  return rel;
}
