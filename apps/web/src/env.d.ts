/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __RUNTIME_PLUGINS__: boolean;

interface ImportMetaEnv {
  readonly VITE_WRITING_STATE_TRACE?: string;
  readonly VITE_NATIVE_COMMAND_TRACE?: string;
  readonly VITE_AGENT_RUNTIME_PREVIEW?: string;
  readonly VITE_AGENT_RUNTIME_PREVIEW_INSTANCE?: string;
}

declare module "virtual:workbench-composition" {
  export const composition: import("./app/workbenchComposition").WorkbenchComposition;
}
