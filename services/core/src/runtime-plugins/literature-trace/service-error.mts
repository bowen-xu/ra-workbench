// Original literature_trace/service.rs::LiteratureTraceService::error.
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {RuntimePluginError} from '../index.mts';

/** Shared factory for the same Trace error owner; safe to capture before the service class initializes. */
export function traceError(code: string, message: string): NativeHostError {
  return NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message);
}

/** Original resource-load map_err: map the catalog error, propagate other owners unchanged. */
export function traceRuntimeError(cause: unknown): NativeHostError {
  if (!(cause instanceof RuntimePluginError)) throw cause;
  return traceError(cause.code, cause.message);
}
