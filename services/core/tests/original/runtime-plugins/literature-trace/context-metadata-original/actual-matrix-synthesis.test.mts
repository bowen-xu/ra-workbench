import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
import {test} from 'node:test';import assert from 'node:assert/strict';
import {AiError} from '../../../../../src/ai/error.mts';
import {preparedPreview} from './actual-package-fixture.mts';
import {setup,stable,close} from './actual-matrix-synthesis-fixture.mts';
import {withDb,must,requiresPackage} from './actual-matrix-fixture.mts';
test('actual_package_matrix_synthesis_preview_matches_original_and_preserves_error_order',requiresPackage,async t=>{
  const[f,credentials,draft]=await setup(t),expected=await withDb(f.store,db=>preparedPreview(db,credentials,draft)),actual=await f.service.previewAnalysisOverview(f.store,credentials,f.key,structuredClone(draft));assert.deepEqual(stable(actual),stable(expected));assert.equal(actual.evidencePreview.length,2);
  for(let case_=0;case_<5;case_++){const changed=structuredClone(draft),context=must(changed.matrixSynthesisContext);switch(case_){case 0:context.title='';context.matrixRevision=200n;break;case 1:context.matrixRevision=200n;break;case 2:requireFixtureValue(context.inputs[0]).objectKind='wrong';requireFixtureValue(context.inputs[1]).objectId='absent';break;case 3:requireFixtureValue(context.inputs[0]).objectRevision=200n;break;default:changed.scopeItems.reverse();}
    let old:AiError|undefined;await assert.rejects(withDb(f.store,db=>preparedPreview(db,credentials,changed)),error=>{assert.ok(error instanceof AiError);old=error;return true;});await assert.rejects(f.service.previewAnalysisOverview(f.store,credentials,f.key,changed),error=>{assert.ok(error instanceof AiError);assert.equal(error.code(),must(old).code());assert.ok(error.message.includes(must(old).message),error.message+' / '+must(old).message);return true;});
  }await close(f);
});
