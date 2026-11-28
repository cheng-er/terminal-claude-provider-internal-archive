import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog, defaults, configOptions, providerCatalog, initializeModelCatalog, getManifestModels, modelCatalogStatus} from '../../stage/terminal-chat/managed-contract.mjs';

test('model labels remain clean while catalog status identifies fallback and installed data', () => {
  const models = structuredClone(getManifestModels());
  const visible = structuredClone(catalog);
  const assertLabels = () => {
    const models = providerCatalog().models;
    const options = configOptions(defaults()).find(option => option.id === 'model').options;
    assert.ok(models.length > 0);
    for (const model of models) assert.doesNotMatch(model.label, /内置目录/);
    for (const option of options) assert.doesNotMatch(option.name, /内置目录/);
  };
  initializeModelCatalog({readManifest(){throw Object.assign(Error('missing'), {code:'NO_MODEL_ENTRY'});}});
  assert.equal(modelCatalogStatus.source, 'vendor');
  assertLabels();
  initializeModelCatalog({readManifest(){return {all:models,visible,paseoVersion:'future'};}});
  assert.equal(modelCatalogStatus.source, 'installed');
  assertLabels();
});
