import path from 'node:path';
import {migrationReviewHash} from './plugin-migration.mjs';
import {fail} from './platform.mjs';

export function cliStepFactory(name,{spec,deps}){
  const cli=deps.pluginCli;
  const list=async()=>{
    const rows=(await cli.list()).filter(row=>row.id==='terminal-claude-provider');
    if(rows.length>1)fail('PLUGIN_STATE_UNEXPECTED');
    return rows[0];
  };
  const revision=async()=>deps.pluginRevision(await cli.list());
  const daemon=async()=>({localDaemon:(await cli.daemonStatus()).localDaemon});
  const atRevision=row=>row.kind==='git'&&row.currentRevision===spec.commit;
  const success=()=>({ok:true,code:null});
  function step({read,reached,check,change,undo,code,final=false}){
    const verify=async()=>reached(await read())?success():{ok:false,code};
    return {name,async plan(){
      const summary=await read();
      check?.(summary);
      return {summary,digest:migrationReviewHash(summary)};
    },async apply({summary}){
      if(change){
        const current=await read();
        if(!reached(current)){check?.(current);await change();}
      }
      return {journal:summary};
    },verify,async rollback(journal,planResult){
      if(name==='remove-directory-plugin')return {ok:false,code:'ROLLBACK_REQUIRES_CHAIN'};
      await undo?.(planResult?.summary??journal);
      return success();
    },...(final?{final:verify}:{})};
  }
  const requireGit=row=>{if(row.kind!=='git'||!row.currentRevision)fail('PLUGIN_STATE_UNEXPECTED');};
  const daemonIdentity=status=>{
    const pid=status?.pid;
    const identity=Number.isSafeInteger(pid)&&pid>0?deps.processIdentity(pid):null;
    if(!identity)fail('MANAGEMENT_DAEMON_IDENTITY_UNAVAILABLE');
    return {pid:identity.pid,createdAt:identity.createdAt};
  };
  switch(name){
    case 'disable-old-plugin':
      return step({read:revision,check:row=>{if(!row.found)fail('PLUGIN_STATE_UNEXPECTED');},
        reached:row=>row.found&&row.enabled===false,change:()=>cli.disable(),
        undo:row=>row.enabled?cli.enable():undefined,code:'PLUGIN_STATE_UNEXPECTED'});
    case 'stop-daemon':
      return step({read:daemon,reached:row=>row.localDaemon==='stopped',
        change:()=>cli.daemonStop(),undo:()=>cli.daemonStart(),
        code:'MIGRATION_DAEMON_STATE_MISMATCH',final:false});
    case 'start-management-daemon':
      return {
        name,
        async plan(){
          const summary=await daemon();
          return {summary,digest:migrationReviewHash(summary)};
        },
        async apply({summary}){
          const current=await daemon();
          if(current.localDaemon!=='running')await cli.daemonStart();
          const managementDaemon=daemonIdentity(await cli.daemonStatus());
          return {journal:{...summary,managementDaemon}};
        },
        verify:async()=>(await daemon()).localDaemon==='running'?success():{ok:false,code:'MIGRATION_DAEMON_STATE_MISMATCH'},
        async rollback(){
          await cli.daemonStop();
          return success();
        }
      };
    case 'stop-management-daemon':
      return {
        name,
        async plan(){
          const status=await cli.daemonStatus();
          if(status?.localDaemon!=='running')fail('MANAGEMENT_DAEMON_IDENTITY_UNAVAILABLE');
          const summary={localDaemon:'running',managementDaemon:daemonIdentity(status)};
          return {summary,digest:migrationReviewHash(summary)};
        },
        async apply({summary}){
          const current=await daemon();
          if(current.localDaemon!=='stopped')await cli.daemonStop();
          return {journal:summary};
        },
        verify:async()=>(await daemon()).localDaemon==='stopped'?success():{ok:false,code:'MIGRATION_DAEMON_STATE_MISMATCH'},
        async final(planResult){
          const expected=planResult?.summary?.managementDaemon;
          if(!expected||typeof expected!=='object'||Array.isArray(expected)||
            !Number.isSafeInteger(expected.pid)||expected.pid<=0||
            typeof expected.createdAt!=='string'||!expected.createdAt){
            return {ok:false,code:'MIGRATION_JOURNAL_INCOMPLETE'};
          }
          const current=deps.processIdentity(expected.pid);
          if(!current||current.createdAt!==expected.createdAt)return success();
          return {ok:false,code:'MANAGEMENT_DAEMON_STILL_RUNNING'};
        },
        async rollback(){
          await cli.daemonStart();
          return success();
        }
      };
    case 'remove-directory-plugin':
      return step({async read(){
        const row=await list();
        return {found:!!row,path:row?.path??null,kind:row?.installation?.identity?.kind??null,directory:row?.installation?.identity?.path??null};
      },check:row=>{
        if(row.kind!=='directory'||![row.path,row.directory].every(p=>typeof p==='string'&&path.isAbsolute(p)&&path.relative(spec.liveDirectoryPlugin,p)===''))fail('PLUGIN_STATE_UNEXPECTED');
      },reached:row=>!row.found,change:()=>cli.remove(),code:'PLUGIN_STATE_UNEXPECTED'});
    case 'install-git-plugin':
      return step({read:revision,check:row=>{if(row.found)fail('PLUGIN_STATE_UNEXPECTED');},reached:atRevision,
        change:()=>cli.install({remote:spec.remote,ref:spec.commit,pluginPath:spec.pluginPath}),undo:()=>cli.remove(),code:'MIGRATION_REVISION_MISMATCH'});
    case 'update-git-plugin':
      return step({read:revision,check:requireGit,reached:atRevision,change:()=>cli.update({ref:spec.commit}),
        undo:row=>cli.update({ref:row.currentRevision}),code:'MIGRATION_REVISION_MISMATCH'});
    case 'verify-revision':
      return step({read:revision,reached:atRevision,code:'MIGRATION_REVISION_MISMATCH',final:true});
    default:return null;
  }
}
