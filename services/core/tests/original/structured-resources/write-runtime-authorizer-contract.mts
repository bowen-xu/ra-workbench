/** Pure physical callback boundary for original rusqlite Connection::authorizer.
 * This is a binding contract, not a declarative-rule approximation: original callback body is in the test.
 * The Node binding delegates to the same real worker callback adapter as the other original SQL tests.
 */
import type {Connection} from './remaining-original-fixture.mts';
export type AuthAction = {kind: 'transaction'; operation: 'unknown' | 'rollback' | 'begin'} | {kind: 'other'};
export type Authorization = 'allow' | 'deny';
export type InstallAuthorizer = (connection: Connection, callback: (action: AuthAction) => Authorization) => void;
