// The parent build maps this private specifier to one explicit, audited profile; no NODE_ENV fallback exists.
import {DEBUG_ASSERTIONS,DEVELOPMENT_DATA} from '#app-build-profile';
export {DEBUG_ASSERTIONS,DEVELOPMENT_DATA};
export function requireDevelopmentBuild(){if(!DEBUG_ASSERTIONS||!DEVELOPMENT_DATA)throw new Error('development-data entry is absent from the production build');}
export {loadDevelopmentEntries} from '#app-development-entries';

export function isDevelopmentDataBuild(): boolean {return DEBUG_ASSERTIONS && DEVELOPMENT_DATA;}
