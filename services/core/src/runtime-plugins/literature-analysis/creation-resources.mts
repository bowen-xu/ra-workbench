// Original analysis/creation_resources.rs. Keep nested conversation resource loading at its original position.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
import type {ConversationStatements} from './conversation-store.mts';
import type {CreationStatements} from './creation-store.mts';
export class CreationResources {
  private constructor(private readonly latest: string, private readonly conversationResources: ConversationResources, private readonly supersede: string, private readonly create: string, private readonly turn: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<CreationResources> {return new CreationResources(
      await loadText(catalog, package_, 'literature_library', 'data/analysis-history-latest.v1.sql', '26d43786d1905051ee8818a6f1494f6c89d09857691cb9cc76970957aa9be5e4'),
      await ConversationResources.load(catalog, package_),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-supersede.v1.sql', 'c35ec79c02d27823a97063629869cdbe497738dafb790c8397171b2e4c302dcc'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-create.v1.sql', '6fd144aa49c5b9fb19f641dbdc17e37e94a80fc4e1d7ae201bfbe71464f9b876'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-create-turn.v1.sql', 'e1777d5ae3066bc099ac7c14796d47141676d6ec9f19ff688002a58532cf1ab2'));}
  creation(): CreationStatements {return {latest: this.latest, supersede: this.supersede, create: this.create, turn: this.turn};}
  conversation(): ConversationStatements {return this.conversationResources.statements();}
}
export class ConversationResources {
  private constructor(private readonly active: string, private readonly pointer: string, private readonly title: string, private readonly setPointer: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ConversationResources> {return new ConversationResources(
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-generation-active.v1.sql', '6002731e630ec5a78b0936cba99bf3727727ccdd4d3c85f72431fb9fb6b42bc7'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-generation-pointer.v1.sql', '26869cede9fbdea82bb355be3fa7e10d818900ee8782bc89232cef1441bf854c'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-generation-title.v1.sql', 'dd64107e82954da4eb46e68c5d0dba019e5288f52b9966ca0197c5a29ffc1024'),
      await loadText(catalog, package_, 'literature_library', 'data/analysis-workflow-generation-set-pointer.v1.sql', '33adc1254a3fcc74a4568c6929fadefdb2394ce52819095adbbc4020f12e48bf'));}
  statements(): ConversationStatements {return {active: this.active, pointer: this.pointer, title: this.title, setPointer: this.setPointer};}
}
