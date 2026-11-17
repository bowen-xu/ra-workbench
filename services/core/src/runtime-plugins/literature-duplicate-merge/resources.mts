// Original fixed outer/inner/rule/bootstrap resources share one accepted plugin package.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {BootstrapResources} from '../literature-nal-bootstrap/index.mts';
import {OuterMergeResources} from './resources/outer.mts';
import {InnerMergeResources} from './resources/inner.mts';
import {MergeRuleResources} from './resources/rules.mts';
export * as outer from './resources/outer.mts';export * as inner from './resources/inner.mts';export * as rules from './resources/rules.mts';
export class MergeResources{constructor(readonly outer:OuterMergeResources,readonly inner:InnerMergeResources,readonly rules:MergeRuleResources,readonly bootstrap:BootstrapResources){}packageKey(){return this.outer.header.packageKey();}static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){return new MergeResources(await OuterMergeResources.load(catalog,package_),await InnerMergeResources.load(catalog,package_),await MergeRuleResources.load(catalog,package_),await BootstrapResources.load(catalog,package_));}clone(){return new MergeResources(this.outer.clone(),this.inner.clone(),this.rules.clone(),this.bootstrap.clone());}}
