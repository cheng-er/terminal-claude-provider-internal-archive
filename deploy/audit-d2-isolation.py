"""Read installed program bytes only; never import or start the products."""
import hashlib, json, pathlib, re, sys

out = pathlib.Path(sys.argv[1])
asar = pathlib.Path('C:/Program Files/Paseo/resources/app.asar')
raw = asar.read_bytes()
header_size = int.from_bytes(raw[4:8], 'little')
header = json.loads(raw[16:16 + int.from_bytes(raw[12:16], 'little')])
files = {}
def walk(node, prefix=''):
    for name, entry in node.get('files', {}).items():
        p = prefix + name
        if 'files' in entry: walk(entry, p + '/')
        else: files[p] = entry
walk(header)
def read(p):
    ent = files[p]
    if ent.get('unpacked'):
        return pathlib.Path(str(asar) + '.unpacked', p).read_bytes()
    start = 8 + header_size + int(ent['offset'])
    return raw[start:start + ent['size']]

patterns = re.compile(r'requestSingleInstanceLock|setAsDefaultProtocolClient|setLoginItemSettings|userData|setPath\(|homedir\(|USERPROFILE|PASEO_HOME|CLAUDE_CONFIG_DIR|\.claude|autoDownload|autoInstallOnAppQuit|autoUpdate|checkForUpdates|updateChannel|updatesEnabled|disable.*[Uu]pdat|enable.*[Uu]pdat|installClaude|settings\.json|\.paseo')
selected = [p for p in files if (
    p.startswith('dist/') and p.endswith('.js') and not p.startswith('dist/renderer/')
    or p.startswith('node_modules/@getpaseo/server/dist/') and p.endswith('.js') and any(x in p.lower() for x in ['hook', 'config', 'path', 'bootstrap', 'daemon-worker'])
)]
evidence = []
for p in selected:
    b = read(p)
    lines = b.decode('utf-8', 'replace').splitlines()
    hits = [{'line': i+1, 'text': line[:1500]} for i, line in enumerate(lines) if patterns.search(line)]
    if hits: evidence.append({'file': p, 'sha256': hashlib.sha256(b).hexdigest(), 'hits': hits})

claude = pathlib.Path('C:/Program Files/nodejs/node_global/node_modules/@anthropic-ai/claude-code/bin/claude.exe')
binary = claude.read_bytes()
needles = [b'CLAUDE_CONFIG_DIR', b'.credentials.json', b'function O4(){let n=process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR', b'function Tye(n="")', b'function Xe(){return{service:Tye', b'function IJn()', b'DISABLE_AUTOUPDATER']
strings = []
for needle in needles:
    hits = []
    for m in [m for m in re.finditer(re.escape(needle), binary) if m.start()>300000000][:8]:
        start, end = max(0, m.start()-150), min(len(binary), m.end()+600)
        excerpt = binary[start:end].decode('ascii', 'replace')
        hits.append({'offset': m.start(), 'excerpt': re.sub(r'[^\x20-\x7e]', '?', excerpt)})
    strings.append({'needle': needle.decode(), 'hits': hits})

ranges = {
    'dist/main.js': [(47,73),(200,207),(698,718),(832,860)],
    'dist/settings/desktop-settings.js': [(12,40),(98,127)],
    'dist/settings/desktop-settings-electron.js': [(7,11)],
    'dist/features/auto-updater.js': [(83,105),(144,171)],
    'node_modules/@getpaseo/server/dist/server/terminal/agent-hooks/agent-hook-installer.js': [(31,41),(85,100)],
    'node_modules/@getpaseo/server/dist/server/terminal/agent-hooks/claude/claude.js': [(17,24)],
    'node_modules/@getpaseo/server/dist/server/server/orchestration-skills/internal/paths.js': [(13,19)],
    'node_modules/@getpaseo/server/dist/server/server/bootstrap.js': [(384,387)],
    'dist/daemon/node-entrypoint-launcher.js': [(5,29)],
}
excerpts=[]
for p,rs in ranges.items():
    b=read(p);lines=b.decode('utf-8').splitlines()
    excerpts.append({'file':p,'sha256':hashlib.sha256(b).hexdigest(),
                     'ranges':[{'from':a,'to':z,'text':'\n'.join(lines[a-1:z])} for a,z in rs]})
registration=[]
for p in files:
    if not p.endswith(('.js','.cjs','.mjs')): continue
    text=read(p).decode('utf-8','replace')
    for m in re.finditer(r'setAsDefaultProtocolClient|setLoginItemSettings|DISABLE_AUTO_UPDATE|disableAutoUpdate|autoUpdatesEnabled',text):
        registration.append({'file':p,'line':text.count('\n',0,m.start())+1,'api':m.group()})
pin=json.loads((pathlib.Path(__file__).parent/'../artifacts/m6/integrated-ebb9/reviewed-cli.json').read_text(encoding='utf-8'))
pin_files=[{'path':f['path'],'expected':f['sha256'],'actual':hashlib.sha256(pathlib.Path(f['path']).read_bytes()).hexdigest()} for f in pin['admissionPin']['files']]
renderer=[]
for p in (asar.parent/'app-dist').rglob('*.js'):
    b=p.read_bytes();text=b.decode('utf-8','replace')
    hits=[]
    for m in re.finditer(r'checkForUpdates|autoUpdates?\b|Automatic updates',text):
        hits.append({'offset':m.start(),'excerpt':text[max(0,m.start()-100):m.end()+240]})
    if hits:renderer.append({'file':str(p),'sha256':hashlib.sha256(b).hexdigest(),'hits':hits})
result = {'method': 'Static bytes only, no product process, no user configuration read',
          'asarSha256': hashlib.sha256(raw).hexdigest(),
          'claudeSha256': hashlib.sha256(binary).hexdigest(),
          'files': evidence, 'excerpts':excerpts, 'registrationApiHits':registration,
          'reviewedPinFiles':pin_files,'renderer':renderer,'claudeStrings': strings}
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(result, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
print(json.dumps({'filesWithHits':len(evidence),'output':str(out)}, ensure_ascii=False))
