// Read-only evidence for B1/B3 against the installed Claude and Paseo.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readAuthenticodeSignature} from '../../stage/terminal-chat/native-mcp-launch-trust.mjs';
import {readClaudeFileVersion,readClaudePackageVersion} from '../../stage/terminal-chat/claude-version.mjs';
import {DEFAULT_PASEO_INSTALL_ROOT,loadInstalledClaudeManifest,initializeModelCatalog,catalog,getManifestModels,modelCatalogStatus} from '../../stage/terminal-chat/managed-contract.mjs';
const claudeExe=process.env.M6_CLAUDE_EXE??path.join(process.env.ProgramFiles??'C:\\Program Files','nodejs','node_global','node_modules','@anthropic-ai','claude-code','bin','claude.exe');
const output=path.resolve(import.meta.dirname,'../../artifacts/m6-b/launch-model-b-1113/real-install-readonly.json');
const started=Date.now(),sha256=createHash('sha256').update(fs.readFileSync(claudeExe)).digest('hex'),signature=readAuthenticodeSignature(claudeExe),fileVersion=readClaudeFileVersion(claudeExe),packageVersion=readClaudePackageVersion(claudeExe);
const claudeVersion=packageVersion??fileVersion??undefined,asarPath=path.join(DEFAULT_PASEO_INSTALL_ROOT,'resources','app.asar'),loaded=loadInstalledClaudeManifest({installRoot:DEFAULT_PASEO_INSTALL_ROOT,claudeVersion}),status=initializeModelCatalog({installRoot:DEFAULT_PASEO_INSTALL_ROOT,claudeVersion});
const result={readOnly:true,ranClaude:false,claude:{path:claudeExe,sha256,fileVersion,packageVersion,signature},paseo:{installRoot:DEFAULT_PASEO_INSTALL_ROOT,asarPath,version:status.paseoVersion,manifestSource:status.source,manifestSha256:loaded.sha256},catalog:catalog.map(m=>m.id),manifestModels:getManifestModels().map(m=>m.id),status:{...modelCatalogStatus,catalogCount:catalog.length},elapsedMs:Date.now()-started};
fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({output,bytes:fs.statSync(output).size,fileVersion,packageVersion,paseoVersion:status.paseoVersion,catalogCount:catalog.length,hasFable:catalog.some(m=>m.id==='claude-fable-5-2'),hasMythos:catalog.some(m=>m.id==='claude-mythos-5-2'),signature:signature.status,subject:signature.subject},null,2));
