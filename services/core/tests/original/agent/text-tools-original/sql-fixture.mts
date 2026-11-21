// Original test-authored trigger reasons; keep arbitrary SQL content out of diagnostics.
import {openFixtureConnection as open} from '../sqlite-fixture-owner.mts';
export async function openFixtureConnection(filename=':memory:') {const db=await open(filename);if(db.declareErrorMessages!==undefined)await db.declareErrorMessages(['synthetic recovery receipt failure','forced legacy failure']);return db;}
