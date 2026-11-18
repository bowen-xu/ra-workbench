/** Pure physical callback boundary for original rusqlite Connection::authorizer.
 * This is a binding contract, not a declarative-rule approximation: original callback body is in the test.
 * @appthreat/sqlite3 9.1.0 does not expose the required stateful callback; Node binding remains unresolved.
 */
import type {Connection} from './remaining-original-fixture.mts';
export type AuthAction = {kind: 'transaction'; operation: 'unknown' | 'rollback' | 'begin'} | {kind: 'other'};
export type Authorization = 'allow' | 'deny';
export type InstallAuthorizer = (connection: Connection, callback: (action: AuthAction) => Authorization) => void;
