// Only the isolated legacy preview acceptance process loads this precondition.
import assert from 'node:assert/strict';
import {DEBUG_ASSERTIONS,DEVELOPMENT_DATA} from '#app-build-profile';
assert.equal(DEBUG_ASSERTIONS,true,'preview must select the actual development profile');
assert.equal(DEVELOPMENT_DATA,true,'preview must select the actual development-data profile');
