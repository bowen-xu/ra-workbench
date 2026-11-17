// Original scoped_text_files/path.rs delegates to the single shared SDK path policy.
import {validateRelativePath as validateSharedPath} from '@research-assistant/workbench-backend-sdk';
import {TextFileError} from '../scoped-text-files.mts';
export function validateRelativePath(relative:string):string{try{return validateSharedPath(relative);}catch{throw new TextFileError('InvalidPath');}}
