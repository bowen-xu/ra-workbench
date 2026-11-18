// Original Core startup source composition; independent packages supply finite domain bindings.
import type {AppStoreSources} from '../storage/index.mts';
import {source} from './context-catalog.mts';
export function sources():AppStoreSources{return{contextCatalogSource:source()};}
