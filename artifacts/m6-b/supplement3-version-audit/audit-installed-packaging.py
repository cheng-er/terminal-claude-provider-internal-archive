import urllib.request,json,pathlib,tarfile,io,hashlib,base64,struct,difflib
root=pathlib.Path('artifacts/m6-b/supplement3-version-audit');meta=json.loads((root/'cli-0.16.0-beta.2-registry.json').read_text());blob=urllib.request.urlopen(meta['dist']['tarball'],timeout=30).read();assert 'sha512-'+base64.b64encode(hashlib.sha512(blob).digest()).decode()==meta['dist']['integrity'];archive=tarfile.open(fileobj=io.BytesIO(blob),mode='r:gz');npm=archive.extractfile('package/dist/commands/plugin/scaffold.js').read()
f=open('C:/Program Files/Paseo/resources/app.asar','rb');h=f.read(16);tree=json.loads(f.read(struct.unpack('<I',h[12:16])[0]));offset=8+struct.unpack('<I',h[4:8])[0]
def installed(relative):
 node=tree
 for part in relative.split('/'):node=node['files'][part]
 f.seek(offset+int(node['offset']));return f.read(node['size'])
actual=installed('node_modules/@getpaseo/cli/dist/commands/plugin/scaffold.js');diff=''.join(difflib.unified_diff(npm.decode().splitlines(True),actual.decode().splitlines(True),fromfile='npm-beta.2/scaffold.js',tofile='installed-beta.2/scaffold.js'));(root/'installed-packaging.diff').write_text(diff,encoding='utf8');print('INSTALLED_SCAFFOLD_ONLY_CR_DIFFERENCE',actual.replace(bytes([13]),b'')==npm.replace(bytes([13]),b''))
packageDelta=[]
for package in ['cli','client']:
 a=json.loads((root/'npm-source'/package/'0.16.0-beta.2/package.json').read_text());b=json.loads(installed('node_modules/@getpaseo/'+package+'/package.json'));packageDelta.append({'package':package,'installedVersion':b['version'],'npmVersion':a['version'],'differentKeys':{k:{'npm':a.get(k),'installed':b.get(k)} for k in set(a)|set(b) if a.get(k)!=b.get(k)},'exportsEqual':a.get('exports')==b.get('exports')})
(root/'installed-manifest-delta.json').write_text(json.dumps(packageDelta,indent=2),encoding='utf8');print(json.dumps(packageDelta,indent=2))
backup=pathlib.Path('C:/Users/程环宇/.paseo/worktrees/1qvms7fx/terminal-native-1112/artifacts/m6/vendor-preview-jTxasH/source/node_modules/@getpaseo/client');checks=[]
for relative in ['dist/daemon-client.js','dist/node/index.js','dist/connection/index.js','dist/connection/legacy.js']:

 if not (backup/relative).is_file():
  checks.append({'file':relative,'available':False});continue
 a=(backup/relative).read_bytes();b=(root/'npm-source/client/0.16.0-beta.1'/relative).read_bytes();checks.append({'file':relative,'backupSha256':hashlib.sha256(a).hexdigest(),'npmBeta1Sha256':hashlib.sha256(b).hexdigest(),'matches':a==b})
(root/'beta1-backup-crosscheck.json').write_text(json.dumps({'source':str(backup),'declaredVersion':json.loads((backup/'package.json').read_text())['version'],'files':checks},indent=2),encoding='utf8');print('BETA1_BACKUP_MATCHES',sum(x.get('matches',False) for x in checks),len(checks))
