function notImplemented(){
  return Object.assign(Error('DISPOSE_NOT_IMPLEMENTED'),{code:'DISPOSE_NOT_IMPLEMENTED'});
}

export async function disposePreview({registry,agentsRoot}={}){
  throw notImplemented();
}

export async function disposeApply({registry,agentsRoot,reviewHash,backupDir,journalFile}={}){
  return {ok:false,code:'DISPOSE_NOT_IMPLEMENTED',detail:{}};
}
