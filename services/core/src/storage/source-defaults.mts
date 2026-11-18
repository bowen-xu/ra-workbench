/** Original storage_runtime.rs:14–39 derived AppStoreSources::default.
 * Nullable providers remain absent; the existing ContextCatalogSource owns its own default.
 * Construct values only, without resolving a provider or initializing a runtime. */
import {ContextCatalogSource} from '../agent/context-catalog.mts';
import type {AppStoreSources} from './ports.mts';
export function appStoreSourcesDefault(): AppStoreSources {
  return {contextCatalogSource: new ContextCatalogSource()};
}
