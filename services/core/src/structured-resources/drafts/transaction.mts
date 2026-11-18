// Original drafts/transaction.rs. Same typed adaptation as original review boundary, with generic result values.
// All physical control, rollback/commit and confirmed settlement remain with the unique frozen HBS owner.
export {beforeTransaction as before, settle, confirm, flow} from '../review/boundary.mts';
