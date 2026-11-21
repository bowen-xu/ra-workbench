import {originalSql} from '../sqlite-hooks.mts';
import type {InstallAuthorizer} from './write-runtime-authorizer-contract.mts';

/** Decode the actual pinned rusqlite transaction action; SQLite invokes this
 * callback while preparing the same statement on the retained worker connection. */
export const installAuthorizer: InstallAuthorizer = (connection, callback) => {
  originalSql(connection).authorizer(context => {
    const action = context.action;
    return callback(action.kind === 'Transaction' ? {kind: 'transaction',
      operation: action.operation === 'Begin' ? 'begin' : action.operation === 'Rollback' ? 'rollback' : 'unknown'} : {kind: 'other'});
  });
};
