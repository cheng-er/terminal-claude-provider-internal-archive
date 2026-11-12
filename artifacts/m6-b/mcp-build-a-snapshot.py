import hashlib, io, json, pathlib, shutil, subprocess, tarfile

base = 'f663987'
root = pathlib.Path('artifacts/m6-b/mcp-a-f663987').resolve()
root.mkdir(parents=True, exist_ok=True)
archive = subprocess.check_output(['git', 'archive', base, 'stage', 'tests'])
count = 0
with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
    for member in tar:
        if not member.isfile():
            continue
        target = (root / member.name).resolve()
        if not target.is_relative_to(root):
            raise RuntimeError('Archive escaped snapshot root')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(tar.extractfile(member).read())
        count += 1
sources = [
    'stage/terminal-chat/native-identity.mjs',
    'stage/terminal-chat/launch-spec.mjs',
    'stage/terminal-chat/managed-launcher.mjs',
    'stage/terminal-chat/native-run-guard.mjs',
    'stage/terminal-chat/native-cli-admission.mjs',
    'stage/terminal-chat/native-mcp-private-config.mjs',
    'tests/m6-identity.test.mjs',
    'tests/m6-run-guard.test.mjs',
    'tests/m6-cli-admission-fixture.mjs',
    'tests/m6-cli-admission.test.mjs',
    'tests/m6-cli-pin-capture.test.mjs',
    'tests/m6-mcp-run-guard.test.mjs',
    'tests/m6-mcp-private-config.test.mjs',
]
manifest = []
for name in sources:
    source = pathlib.Path(name)
    target = root / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)
    manifest.append({'file': name, 'sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
                     'overlayEqual': source.read_bytes() == target.read_bytes()})
pathlib.Path('artifacts/m6-b/mcp-joint-overlay.json').write_text(
    json.dumps({'baseCommit': subprocess.check_output(['git', 'rev-parse', base]).decode().strip(),
                'archivedFileCount': count, 'snapshot': str(root), 'overlay': manifest}, indent=2),
    encoding='utf8')
print(json.dumps({'archived': count, 'overlay': len(manifest), 'snapshot': str(root)}))
