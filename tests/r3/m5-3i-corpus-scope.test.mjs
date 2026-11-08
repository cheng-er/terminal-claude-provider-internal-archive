import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {CORPUS_EXCLUDED_PREFIXES,corpusExcluded,corpusSources,hashTestCorpus,excludedCorpusInventory} from '../support/corpus-scope.mjs';
import {ownedDirectory} from '../support/owned.mjs';
test('exact corpus exclusions preserve drift detection for every other source',()=>{
 const owned=ownedDirectory(process.env.M5_RUN_ROOT,'corpus-scope-'),root=owned.directory;
 const put=(p,text)=>{const f=path.join(root,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,text);};
 const digest=()=>hashTestCorpus({files:corpusSources(root),core:[],catalog:'catalog',legacy:'legacy'});
 let facts;
 try{
  assert.deepEqual([...CORPUS_EXCLUDED_PREFIXES],['tests/r3/s1l-','tests/r3/s1o-','tests/fixtures/s1l/','tests/fixtures/s1o/']);
  put('tests/r3/normal.test.mjs','baseline');const before=digest();
  for(const p of ['tests/r3/s1l-changing.test.mjs','tests/r3/s1o-changing.test.mjs','tests/fixtures/s1l/input.json','tests/fixtures/s1o/input.json'])put(p,'parallel change');
  const excludedOnly=digest();assert.equal(excludedOnly,before,'only the four authorized prefixes may be omitted');
  const inventory=excludedCorpusInventory(root);assert.equal(inventory.excludedFileCount,4);assert(Object.values(inventory.countsByPrefix).every(n=>n===1));
  for(const p of ['tests/r3/s1l.test.mjs','tests/r3/s1o.test.mjs','tests/r3/nested/s1l-other.mjs','tests/fixtures/s1l-extra/input.json','tests/fixtures/s1o-extra/input.json'])assert.equal(corpusExcluded(p),false,p);
  put('tests/r3/m5-3i-outside-prefix.mjs','new source');const after=digest(),sources=corpusSources(root);
  assert.notEqual(after,before,'a new source outside the exclusion list must change testHash');assert(sources.some(f=>f.source==='tests/r3/m5-3i-outside-prefix.mjs'));assert.equal(sources.length,2);
  facts={before,excludedOnly,after,excludedStable:excludedOnly===before,outsideAdditionDetected:after!==before,sources,inventory};
 }finally{const cleanup=owned.cleanup();assert(cleanup.ok);if(facts)fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3i-s2-corpus-guard.json'),JSON.stringify({...facts,cleanup:true},null,2));}
});
