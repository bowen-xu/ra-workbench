import {templateSnapshotValue} from '../fixture-values.mts';
import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
/** Original analysis_candidate.rs evidence/content/counts helper bodies. */
import type {AiRun} from '../../../../../src/ai/generation-support.mts';
import type {AiEvidenceBundle} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {preparedContext} from './actual-package-fixture.mts';import {Fixture,withDb,rowValues,must} from './actual-matrix-fixture.mts';import {json} from './actual-analysis-template-fixture.mts';
export async function evidence(f:Fixture,key:string,run:AiRun){const prepared=await withDb(f.store,db=>preparedContext(db,'paper',['selected']));return f.service.persistAnalysisDoclingEvidence(f.store,key,run,prepared.contextItems,new Map());}
export function content(run:AiRun,bundle:AiEvidenceBundle){const profile=must(run.overviewProfile),quote=bundle.items[0];return json({kind:'paper_overview_unit_v1',schemaVersion:1,profileId:'paper_template_v1',paperTemplate:templateSnapshotValue(profile.paperTemplate),fields:[{field:must(profile.fieldKinds[0]),status:'filled',statements:[{id:'question-1',text:'Synthetic research question.',epistemicRole:'source_paraphrase',evidenceItemIds:[requireFixtureValue(quote).citationKey],evidenceQuotes:[{evidenceItemId:requireFixtureValue(quote).citationKey,quote:requireFixtureValue(quote).quoteExact}]}]}]});}
export const counts=(f:Fixture)=>withDb(f.store,db=>rowValues(db,'select (select count(*) from ai_candidates),(select count(*) from ai_candidate_revisions)'));
