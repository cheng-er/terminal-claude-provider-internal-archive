import {fail} from './platform.mjs';
import {ROLLBACK_ACTIONS} from './plugin-migration-rollback-contract.mjs';

function notImplemented() {
  fail('NOT_IMPLEMENTED');
}

export function configRollbackActionFactory(id, {spec, deps, tx, stepFactory}) {
  if (!Object.hasOwn(ROLLBACK_ACTIONS, id) || ROLLBACK_ACTIONS[id].owner !== 'config') return null;
  return {
    id,
    async plan() { return notImplemented(); },
    async apply(planResult) { return notImplemented(); },
    async verify(planResult) { return notImplemented(); }
  };
}
