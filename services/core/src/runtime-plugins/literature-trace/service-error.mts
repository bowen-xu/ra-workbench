// Original literature_trace/service.rs::LiteratureTraceService::error.
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';

/** Shared factory for the same Trace error owner; safe to capture before the service class initializes. */
export function traceError(code: string, message: string): NativeHostError {
  return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message);
}
