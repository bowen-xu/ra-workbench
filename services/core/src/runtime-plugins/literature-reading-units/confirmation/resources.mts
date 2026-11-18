// Original confirmation/resources.rs. Exact statement pins and original load order.
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {loadText} from '../../data.mts';
import {ReadingUnitAcceptanceSql} from '../accepted.mts';
interface Resources {
 readonly template_lookup: string;
 readonly ordinary_lookup: string;
 readonly template_link: string;
 readonly update: string;
 readonly current_revision: string;
 readonly revert: string;
 readonly restore: string;
 readonly snapshot: string;
 readonly snapshot_evidence: string;
 readonly evidence_delete: string;
 readonly evidence_insert: string;
 readonly evidence_restore: string;
 readonly revision_insert: string;
 readonly acceptance: ReadingUnitAcceptanceSql;
}
export interface ConfirmationUnitSql extends Resources {}
export class ConfirmationUnitSql {
 private constructor(values:Resources){Object.assign(this,values);}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage):Promise<ConfirmationUnitSql>{return new ConfirmationUnitSql({
  template_lookup: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-template-lookup.v1.sql','30192695659e764682036defa03dd493910238659d576616505978c5d2df82b1'),
  ordinary_lookup: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-ordinary-lookup.v1.sql','44ce8f0762608c35220e8a910e48ba6836aa5bffeaec919c0455d47965dff3ad'),
  template_link: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-template-link.v1.sql','f87b929815183f1e9915fac73b6778a9018b64ff4d797d8ff235f4785a355393'),
  update: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-update.v1.sql','a580c82192a056e61364d849307bc7b962070b480d455d4ea36666cf7c8d844e'),
  current_revision: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-current-revision.v1.sql','85216f0701b9af452d433caf13f5f7d9862d97d3aa929be4dfb699c9fe53e974'),
  revert: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-revert.v1.sql','8d66a0e17a6be29af0ed949bcb015d035be763efefde1aee3f3ae7ab0721fb4f'),
  restore: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-restore.v1.sql','110930d51f66ee96e042f54dd36ee7e7f139814993eae179b35423c048bb6316'),
  snapshot: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-snapshot.v1.sql','32b5d55c7d8af4ce1f9b16c7ae626f176b75c85f781ac9d4ddf088fe567059e9'),
  snapshot_evidence: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-snapshot-evidence.v1.sql','7a87903fe3d7859aa6ec78610ee78bff43cbe8bf78e07b377bfd1ae6020fbb92'),
  evidence_delete: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-evidence-delete.v1.sql','282e6d85f6100e7de8f4eb076f93d9cfdb42eff42c3edd417438621fbfc48923'),
  evidence_insert: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-evidence-insert.v1.sql','0532afda44e67f0217cefcbf8f52ab9b5d3bf2e8743f45dad2a95c47826f4e7e'),
  evidence_restore: await loadText(catalog,package_,'literature_library','data/paper-confirmation-unit-evidence-restore.v1.sql','76efd4c19ff9906bb1c68de136db5d43155dae31ea279e2d39712a264e27f284'),
  revision_insert: await loadText(catalog,package_,'literature_library','data/nal-bootstrap-research-revision-insert.v1.sql','1a31986a2e74182d3f5a70491fec1feda7cde5cd3cefd8d4ffb5723608393e9d'),
  acceptance: await ReadingUnitAcceptanceSql.load(catalog,package_),
 });}
}
