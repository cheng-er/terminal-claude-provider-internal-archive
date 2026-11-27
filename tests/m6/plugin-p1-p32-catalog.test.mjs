import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog, defaults, configOptions, providerCatalog, initializeModelCatalog, getManifestModels} from '../../stage/terminal-chat/managed-contract.mjs';

test('model list visibly identifies built-in fallback and clears the marker for installed data', () => {
  const models = structuredClone(getManifestModels());
  const visible = structuredClone(catalog);
  initializeModelCatalog({readManifest(){throw Object.assign(Error('missing'), {code:'NO_MODEL_ENTRY'});}});
  for (const model of providerCatalog().models) assert.match(model.label, /内置目录/);
  const options = configOptions(defaults()).find(option => option.id === 'model').options;
  for (const option of options) assert.match(option.name, /内置目录/);
  initializeModelCatalog({readManifest(){return {all:models,visible,paseoVersion:'future'};}});
  for (const model of providerCatalog().models) assert.doesNotMatch(model.label, /内置目录/);
  assert.ok(providerCatalog().models.length > 0);
});
