// Original apps/desktop/src-tauri/src/main.rs: the sole application entry delegates to the original library startup.
import {run} from './bootstrap.mts';
import type {DesktopBootstrapPlatform} from './bootstrap-platform.mts';
export const main = (platform: DesktopBootstrapPlatform): Promise<void> => run(platform);
