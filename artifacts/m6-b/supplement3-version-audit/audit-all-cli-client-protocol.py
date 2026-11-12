import urllib.request,json,pathlib,hashlib,base64,tarfile,io,struct
root=pathlib.Path('artifacts/m6-b/supplement3-version-audit');versions=['0.16.0-beta.1','0.16.0-beta.2'];packages=['cli','client','protocol'];dataBy={};evidence=[]
f=open('C:/Program Files/Paseo/resources/app.asar','rb');h=f.read(16);tree=json.loads(f.read(struct.unpack('<I',h[12:16])[0]));offset=8+struct.unpack('<I',h[4:8])[0]
for package in packages:
 for version in versions:
  url='https://registry.npmjs.org/@getpaseo%2f'+package+'/'+version
  with urllib.request.urlopen(url,timeout=20) as r:meta=json.load(r)
  blob=urllib.request.urlopen(meta['dist']['tarball'],timeout=30).read();sri='sha512-'+base64.b64encode(hashlib.sha512(blob).digest()).decode();assert sri==meta['dist']['integrity']
  archive=tarfile.open(fileobj=io.BytesIO(blob),mode='r:gz');rows={}
  for member in archive.getmembers():
   if member.isfile() and member.name.startswith('package/dist/') and member.name.endswith('.js'):
    relative=member.name[len('package/'):];body=archive.extractfile(member).read();rows[relative]=hashlib.sha256(body).hexdigest()
  dataBy[(package,version)]=rows;evidence.append({'package':package,'version':version,'url':url,'tarball':meta['dist']['tarball'],'integrity':sri,'compiledJsFiles':len(rows)})
summary=[];hashes=[]
for package in packages:
 a=dataBy[(package,versions[0])];b=dataBy[(package,versions[1])];same=changed=matched=missing=0;differences=[];mismatches=[]
 for name in sorted(set(a)|set(b)):
  equal=a.get(name)==b.get(name);same+=int(equal);changed+=int(not equal)
  if not equal:differences.append(name)
  node=tree
  try:
   for part in ('node_modules/@getpaseo/'+package+'/'+name).split('/'):node=node['files'][part]
   if node.get('unpacked'):installed=pathlib.Path('C:/Program Files/Paseo/resources/app.asar.unpacked/node_modules/@getpaseo/'+package+'/'+name).read_bytes()
   else:f.seek(offset+int(node['offset']));installed=f.read(node['size'])
   actual=hashlib.sha256(installed).hexdigest();matched+=int(actual==b.get(name))
   if actual!=b.get(name):mismatches.append(name)
  except KeyError:actual=None;missing+=1
  hashes.append({'package':package,'file':name,'beta1':a.get(name),'beta2':b.get(name),'installed':actual})
 summary.append({'package':package,'sameJs':same,'changedJs':changed,'changed':differences,'installedMatchesBeta2':matched,'installedMissing':missing,'installedMismatches':mismatches})
(root/'compiled-js-diff-manifest.json').write_text(json.dumps({'verifiedTarballs':evidence,'summary':summary,'files':hashes},indent=2),encoding='utf8');print(json.dumps(summary,indent=2))
