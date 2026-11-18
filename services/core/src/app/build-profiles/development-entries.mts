// This module is selected only by the combined debug + development-data build profile.
import {requireDevelopmentBuild} from '../development-build.mts';
export async function loadDevelopmentEntries(){requireDevelopmentBuild();return{apiTestHost:await import('../api-test-host.mts'),nativePreviewCheck:await import('../native-preview-check.mts'),workbenchCompositionCheck:await import('../workbench-composition-check.mts'),literatureCatalogCheck:await import('../literature-catalog-check.mts')};}
