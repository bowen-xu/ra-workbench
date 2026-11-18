// Original tauri_plugin_updater-owned Update/Future/JoinHandle boundary. Electron binding is a central integration gate.
export type OfficialPoll<T> = {kind: 'pending'} | {kind: 'ready'; value: T};
/** A retained official operation, polled only while allowed. An eager Promise is not an equivalent pause implementation. */
export interface OfficialUpdateFuture<T> {poll(wake: () => void): OfficialPoll<T>}
export interface OfficialUpdateError {
  kind: 'Reqwest' | 'Minisign' | 'Base64' | 'SignatureUtf8' | 'Network' | 'ReleaseNotFound' | 'TargetNotFound' | 'TargetsNotFound' | 'Io' | 'EmptyEndpoints' | 'Serialization' | 'Semver' | 'UrlParse' | 'InsecureTransportProtocol' | 'AuthenticationFailed' | 'InvalidUpdaterFormat' | 'BinaryNotFoundInArchive' | 'TempDirNotFound' | 'TempDirNotOnSameMountPoint' | 'FailedToDetermineExtractPath' | 'Other';
  timeout?: boolean; connect?: boolean; status?: number | null; message?: string; ioKind?: string; rawOsError?: number | null; line?: number; column?: number;
}
export type OfficialResult<T> = {ok: true; value: T} | {ok: false; error: OfficialUpdateError};
export interface OfficialUpdate {
  readonly version: string;
  download(progress: (length: number, total: bigint | null) => void, finished: () => void): OfficialUpdateFuture<OfficialResult<Uint8Array>>;
  /** Platform owns the worker and returns its nested join/domain outcome, preserving verified bytes. */
  install(bytes: Uint8Array): Promise<{joined: true; result: OfficialResult<void>} | {joined: false}>;
}
export interface ApplicationUpdatePlatform {
  check(timeoutMs: number): Promise<OfficialResult<OfficialUpdate | null>>;
  emit(event: 'application-update-status', status: import('../application-update.mts').UpdateStatus): void;
  restart(): never;
}
