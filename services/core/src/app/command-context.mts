import type {AppHandle} from '../runtime/app-handle.mts';
import type {HistoryWaitWebview} from '../agent/history-wait-commands.mts';
import type {ApplicationUpdatePlatform} from '../application-update/platform.mts';
import type {ImmutableDictionaryAssets} from '../dictionary.mts';
import type {DownloadPlatform} from '../agent/export-download.mts';
import type {NoteExportApplication} from '../note-export/pack.mts';
import type {FontAssetResolver} from '../fonts/types.mts';

/** Trusted invocation context, assembled by the host. None of these owners are
 * decoded from renderer arguments. Each port is the original command's input.
 */
export interface CommandContext {
  readonly application: AppHandle;
  readonly webview: HistoryWaitWebview;
  readonly updates: ApplicationUpdatePlatform;
  readonly dictionary: ImmutableDictionaryAssets;
  readonly download: DownloadPlatform;
  readonly noteExport: NoteExportApplication;
  readonly fontAssets?: FontAssetResolver;
  /** Retains the platform's coalesced, failure-retryable original save/quit path. */
  readonly confirmQuit: () => Promise<void>;
  readonly signal?: AbortSignal;
  /** Aborts when the invoking webview/document scope closes (e.g. reload or window destroy). */
  readonly webviewLifetime?: AbortSignal;
}
