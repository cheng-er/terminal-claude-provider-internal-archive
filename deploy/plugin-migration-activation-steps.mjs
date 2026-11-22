import {fail} from './platform.mjs';

export const ACTIVATION_STEP_NAMES = Object.freeze(['publish-projections', 'commit-activation']);

function notImplemented() {
  fail('NOT_IMPLEMENTED');
}

export function readProjectionsRecord(spec) {
  return notImplemented();
}

export function activationStepFactory(name, {spec, deps}) {
  if (!ACTIVATION_STEP_NAMES.includes(name)) return null;
  return {
    name,
    async plan() { return notImplemented(); },
    async apply(planResult) { return notImplemented(); },
    async verify(planResult) { return notImplemented(); },
    async final(planResult) { return notImplemented(); },
    async rollback(journal, planResult) { return notImplemented(); },
  };
}
