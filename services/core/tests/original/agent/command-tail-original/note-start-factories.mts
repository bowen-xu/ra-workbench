/** Complete original note_start.rs cfg(test) native factory entry points; all checks and execution stay with the original startSelectedChecked. */
import {intoSelected,startSelectedChecked,type StartRequest,type SelectedStartRequest} from '../../../../src/agent/note-start.mts';
type Store=Parameters<typeof startSelectedChecked>[0];type Sessions=Parameters<typeof startSelectedChecked>[1];type Models=NonNullable<Parameters<typeof startSelectedChecked>[4]>;type Factory=Parameters<typeof startSelectedChecked>[5];
export async function startWithFactory(store:Store,sessions:Sessions,request:StartRequest,factory:Factory){return startSelectedWithFactory(store,sessions,intoSelected(request),factory);}
export async function startSelectedWithFactory(store:Store,sessions:Sessions,request:SelectedStartRequest,factory:Factory){return startSelectedChecked(store,sessions,request,null,null,factory);}
export async function startSelectedWithToolsFactory(store:Store,models:Models,sessions:Sessions,request:SelectedStartRequest,factory:Factory){return startSelectedChecked(store,sessions,request,null,models,factory);}
