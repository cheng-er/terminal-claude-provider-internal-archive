import urllib.request,json,pathlib,hashlib,base64,tarfile,io,difflib,struct
root=pathlib.Path('artifacts/m6-b/supplement3-version-audit');root.mkdir(parents=True,exist_ok=True)
files={'cli':['package.json','dist/index.js','dist/run.js','dist/cli.js','dist/commands/agent/send.js','dist/utils/client.js','dist/utils/command-options.js','dist/utils/daemon-target.js'], 'client':['package.json','dist/daemon-client.js','dist/node/index.js','dist/connection/index.js','dist/connection/legacy.js']}
versions=['0.16.0-beta.1','0.16.0-beta.2'];manifest=[];sources={}
for package,paths in files.items():
 for version in versions:
  url='https://registry.npmjs.org/@getpaseo%2f'+package+'/'+version
  with urllib.request.urlopen(url,timeout=20) as r:meta=json.load(r)
  dist=meta['dist'];data=urllib.request.urlopen(dist['tarball'],timeout=30).read();actual='sha512-'+base64.b64encode(hashlib.sha512(data).digest()).decode();assert actual==dist['integrity'],(package,version,'integrity mismatch')
  (root/(package+'-'+version+'-registry.json')).write_text(json.dumps({'name':meta['name'],'version':meta['version'],'dist':dist},indent=2),encoding='utf8')
  archive=tarfile.open(fileobj=io.BytesIO(data),mode='r:gz')
  for relative in paths:
   member=archive.getmember('package/'+relative);assert member.isfile();body=archive.extractfile(member).read();sources[(package,version,relative)]=body
   dest=root/'npm-source'/package/version/relative;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(body)
   manifest.append({'package':package,'version':version,'file':relative,'sha256':hashlib.sha256(body).hexdigest(),'tarballIntegrity':actual})
f=open('C:/Program Files/Paseo/resources/app.asar','rb');h=f.read(16);tree=json.loads(f.read(struct.unpack('<I',h[12:16])[0]));offset=8+struct.unpack('<I',h[4:8])[0]
rows=[];diff=[]
for package,paths in files.items():
 for relative in paths:
  a=sources[(package,versions[0],relative)];b=sources[(package,versions[1],relative)];node=tree
  for segment in ('node_modules/@getpaseo/'+package+'/'+relative).split('/'):node=node['files'][segment]
  assert not node.get('unpacked');f.seek(offset+int(node['offset']));installed=f.read(node['size']);same=installed==b
  row={'package':package,'file':relative,'beta1Sha256':hashlib.sha256(a).hexdigest(),'beta2Sha256':hashlib.sha256(b).hexdigest(),'installedSha256':hashlib.sha256(installed).hexdigest(),'beta1EqualsBeta2':a==b,'installedEqualsNpmBeta2':same};rows.append(row)
  if a!=b:diff.extend(difflib.unified_diff(a.decode().splitlines(True),b.decode().splitlines(True),fromfile=package+'/beta.1/'+relative,tofile=package+'/beta.2/'+relative))
(root/'manifest.json').write_text(json.dumps({'registriesVerifiedSRI':True,'files':manifest,'comparison':rows},indent=2),encoding='utf8');(root/'beta1-beta2.diff').write_text(''.join(diff),encoding='utf8')
print(json.dumps({'filesCompared':len(rows),'equalSourceCount':sum(r['beta1EqualsBeta2'] for r in rows),'installedNpmBeta2Matches':sum(r['installedEqualsNpmBeta2'] for r in rows),'changed':[r['package']+'/'+r['file'] for r in rows if not r['beta1EqualsBeta2']],'mismatches':[r['package']+'/'+r['file'] for r in rows if not r['installedEqualsNpmBeta2']]},indent=2))
