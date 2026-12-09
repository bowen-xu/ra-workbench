// Original analysis/creation_resources.rs (retains conversation resources for portrait admission).
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import type {ConversationStatements} from './conversation-store.mts';
export class ConversationResources {
  private constructor(private readonly active: string, private readonly pointer: string, private readonly title: string, private readonly setPointer: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ConversationResources> {
    return new ConversationResources(
      await loadText(catalog, package_, undefined, 'data/analysis-workflow-generation-active.v1.sql', '6002731e630ec5a78b0936cba99bf3727727ccdd4d3c85f72431fb9fb6b42bc7'),
      await loadText(catalog, package_, undefined, 'data/analysis-workflow-generation-pointer.v1.sql', '26869cede9fbdea82bb355be3fa7e10d818900ee8782bc89232cef1441bf854c'),
      await loadText(catalog, package_, undefined, 'data/analysis-workflow-generation-title.v1.sql', 'dd64107e82954da4eb46e68c5d0dba019e5288f52b9966ca0197c5a29ffc1024'),
      await loadText(catalog, package_, undefined, 'data/analysis-workflow-generation-set-pointer.v1.sql', '33adc1254a3fcc74a4568c6929fadefdb2394ce52819095adbbc4020f12e48bf'),
    );
  }
  statements(): ConversationStatements {return {active: this.active, pointer: this.pointer, title: this.title, setPointer: this.setPointer};}
}
