import path from 'node:path';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
if(process.env.NODE_TEST_CONTEXT)throw Error('RUN_WITH_NODE_WITHOUT_TEST_FLAG');
const args=process.argv.slice(2);let evidence;
if(args.length){if(args.length!==2||args[0]!=='--evidence-root'||!path.isAbsolute(args[1]))throw Error('Usage: node run-tests.mjs [--evidence-root <absolute fresh output directory>]');evidence=args[1];}
if(evidence&&fs.existsSync(evidence))throw Error('EVIDENCE_ROOT_MUST_BE_FRESH');
const legacy=path.join(import.meta.dirname,'../artifacts/m6-d1/synthetic-evidence'),scratch=path.resolve(process.env.M6_D1_TEST_SCRATCH ?? 'D:/CCSwitch/tmp/m6-d1');
const dirs=()=>fs.existsSync(scratch)?fs.readdirSync(scratch).sort():[];
function evidenceTree(root){const out={};if(!fs.existsSync(root))return out;for(const e of fs.readdirSync(root,{withFileTypes:true})){const f=path.join(root,e.name);if(e.isDirectory())Object.assign(out,evidenceTree(f));else out[f]=createHash('sha256').update(fs.readFileSync(f)).digest('hex');}return out;}
const gate=spawnSync(process.execPath,[path.join(import.meta.dirname,'check-plugin-p1.mjs')],{stdio:'inherit',windowsHide:true});
if(gate.error)throw gate.error;
if(gate.status!==0)process.exit(gate.status??2);
const sdk=spawnSync(process.execPath,[path.join(import.meta.dirname,'../stage/terminal-chat/tools/build-sdk.mjs'),'--check'],{stdio:'inherit',windowsHide:true});
if(sdk.error)throw sdk.error;
if(sdk.status!==0)process.exit(sdk.status??2);
const history=spawnSync(process.execPath,['--test',path.join(import.meta.dirname,'../tests/m6/plugin-p1-t4h-history.test.mjs')],{stdio:'inherit',windowsHide:true});
if(history.error)throw history.error;
if(history.status!==0)process.exit(history.status??2);
const beforeRoots=dirs(),beforeEvidence=evidenceTree(legacy);
const env={...process.env,M6_TLS_SHORT_ROOT:'1'};for(const k of Object.keys(env))if(/^(PASEO_|TERMINAL_CHAT_|CLAUDE_|GIT_)/i.test(k))delete env[k];delete env.M6_D1_EVIDENCE_ROOT;
if(evidence)env.M6_D1_EVIDENCE_ROOT=evidence;
const result=spawnSync(process.execPath,['--test','--test-concurrency=1',...['deployment.test.mjs','gt-gates.test.mjs','u3a-reviewed-paseo.test.mjs','migration.test.mjs','../tests/m6/plugin-p1-mg2-migration.test.mjs','../tests/m6/plugin-p1-mg3a-objects.test.mjs','../tests/m6/plugin-p1-mg3a-quiesce.test.mjs','../tests/m6/plugin-p1-mg3b-settings.test.mjs','../tests/m6/plugin-p1-mg3c-b-wiring.test.mjs','../tests/m6/plugin-p1-mg3c-b-preflight.test.mjs','../tests/m6/plugin-p1-mg3c-b-settings.test.mjs','../tests/m6/plugin-p1-mg3c-a-publish.test.mjs','../tests/m6/plugin-p1-mg3c-a-commit.test.mjs','../tests/m6/plugin-p1-mg4c-engine.test.mjs','../tests/m6/plugin-p1-mg4c-preview.test.mjs','../tests/m6/plugin-p1-mg4a-provider.test.mjs','../tests/m6/plugin-p1-mg4a-commit.test.mjs','../tests/m6/plugin-p1-mg4b-plugin.test.mjs','../tests/m6/plugin-p1-mg4b-sessions.test.mjs','../tests/m6/plugin-p1-mg4d-chain.test.mjs','../tests/m6/plugin-p1-mg4e-update-switched.test.mjs','../tests/m6/plugin-p1-mg4f-coverage.test.mjs','../tests/m6/plugin-p1-mg4g-native-binding.test.mjs','../tests/m6/plugin-p1-mg4h-native-resume.test.mjs','global-hooks.test.mjs','global-hooks-rework1.test.mjs','global-hooks-rework2.test.mjs','global-hooks-rework3.test.mjs','switch-check-preview.test.mjs','rework1.test.mjs','d2.test.mjs','renewal.test.mjs','d2-rework1.test.mjs','d2-rework1-docs.test.mjs','d2-rework2.test.mjs','claude-link.test.mjs','stale-registration.test.mjs','close-timeout.test.mjs','../tests/m6/plugin-p1-tpt-powershell-timeout.test.mjs','rollback-product-paths.test.mjs'].map(f=>path.join(import.meta.dirname,f))],{env,stdio:'inherit',windowsHide:true});
if(result.error)throw result.error;
const remaining=dirs().filter(n=>!beforeRoots.includes(n)),evidenceUnchanged=JSON.stringify(beforeEvidence)===JSON.stringify(evidenceTree(legacy));
const audit={scratchRootsCreatedAndNotCleaned:remaining,trackedLegacyEvidenceUnchanged:evidenceUnchanged};console.log('# harness '+JSON.stringify(audit));
if(remaining.length||!evidenceUnchanged)process.exitCode=1;else process.exitCode=result.status??1;
if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'harness.json'),JSON.stringify(audit,null,2)+'\n');}
