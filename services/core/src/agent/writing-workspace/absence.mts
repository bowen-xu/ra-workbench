// Original no-follow absence observation: an unregistered file/link/directory still conflicts.
import koffi from 'koffi';
import {validateRelativePath} from '@research-assistant/workbench-backend-sdk';
import {Directory} from '../instructions/directory.mts';
import {normalComponents} from '../instructions.mts';
import {isWritingContextError} from '../writing-context.mts';
import {manuscriptSourceDirectory} from '../../scoped-text-files/legacy.mts';
export async function checkAbsent(root:string,manuscript:string,path:string){let source:string,parts:string[];try{validateRelativePath(path);parts=normalComponents(path);}catch{throw 'invalidInput';}try{source=manuscriptSourceDirectory(root,manuscript);}catch{throw 'unavailable';}let directory:Directory;try{directory=await Directory.root(source);}catch{throw 'unavailable';}try{let device:bigint;try{[device]=await directory.identity();}catch{throw 'unavailable';}for(let index=0;index<parts.length;index++){const name=parts[index]!;if(index===parts.length-1){try{if(await directory.presentNoFollow(name))throw 'conflict';return;}catch(cause){if(isWritingContextError(cause))throw cause;throw 'unavailable';}}let child;try{child=await directory.optionalChild(name);}catch{throw 'conflict';}if(child===null)return;try{if((await child.identity())[0]!==device)throw 'conflict';}catch(cause){await child.close();if(isWritingContextError(cause))throw cause;throw 'unavailable';}await directory.close();directory=child;}throw 'invalidInput';}finally{await directory.close();}}
