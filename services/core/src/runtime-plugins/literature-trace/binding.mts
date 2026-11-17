// Original literature_trace/binding.rs; explicit bootstrap binding resolves no package.
import type {LiteratureTraceService} from './service.mts';
export interface NoteTraceBinding {readonly service: LiteratureTraceService; readonly packageKey: string}
export const cloneNoteTraceBinding = (binding: NoteTraceBinding): NoteTraceBinding => ({service: binding.service, packageKey: binding.packageKey});
