const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process'),dir=process.env.M6_TTY_CASE,spec=JSON.parse(fs.readFileSync(path.join(dir,'mixed-spec.json'),'utf8'));
if(!dir.includes('tty-study-0a6b')||!['stdout','stderr'].includes(spec.redirect))throw Error('Owned mixed case required');
const fd=fs.openSync(path.join(dir,'redirected-'+spec.redirect+'.bin'),'w'),stdio=['inherit',spec.redirect==='stdout'?fd:'inherit',spec.redirect==='stderr'?fd:'inherit'];
const child=spawn('C:/Program Files/Paseo/Paseo.exe',spec.args,{env:process.env,cwd:dir,windowsHide:true,stdio});child.on('error',e=>{fs.writeFileSync(path.join(dir,'mixed-error.json'),JSON.stringify({code:e.code}));process.exitCode=1;});child.on('close',code=>{fs.closeSync(fd);process.exitCode=code??1;});
