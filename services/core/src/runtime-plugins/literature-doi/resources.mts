// Original DOI resource grants; Core owns the exact original independent autocommit positions.
import type {DataField} from '@research-assistant/workbench-backend-sdk/data';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
const TEXT: DataField = {dataType: 'text', nullable: false}, OPTIONAL_TEXT: DataField = {dataType: 'text', nullable: true};
export class DoiResources {
  private constructor(private readonly key: string, readonly resultFailed: AcceptedDataResource, readonly candidateInsert: AcceptedDataResource, readonly jobQueued: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<DoiResources> {
    return new DoiResources(package_.packageKey,
      await load(catalog, package_, 'result-failed', '8e361f52e94765b86e2f7eb123f9712cbfbab1078dc58b35145218a9c97d2f9b', [TEXT, TEXT]),
      await load(catalog, package_, 'candidate-insert', '6a1a5cbc42a5e39de780786d4d95ff43c97c0a8fd71ccf3c15beeee358e294dc', [TEXT, OPTIONAL_TEXT, TEXT, TEXT, TEXT, TEXT, TEXT]),
      await load(catalog, package_, 'job-queued', 'e19da19f93cf50ad23c2134a6a1864ba0ce7783d462d99497c655d1ffac83cfb', [TEXT]));
  }
  packageKey(): string {return this.key;}
}
function load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage, suffix: string, sha256: string, parameters: DataField[]): Promise<AcceptedDataResource> {return AcceptedDataResource.load(catalog, package_, 'literature_library', `data/doi-preview-${suffix}.v1.sql`, {id: `literature.doi-preview.${suffix}`, version: 1, sha256, access: 'write', parameters, columns: []});}
