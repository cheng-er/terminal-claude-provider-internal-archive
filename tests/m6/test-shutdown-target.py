from pathlib import Path
import subprocess, os, json, socket, time, base64, sys

HERE = Path(__file__).resolve().parent
BASE = (HERE / '../../artifacts/m6-https-e2e/DS5-rework4b/negative/shutdown-target').resolve()
BASE.mkdir(parents=True, exist_ok=True)
HELPER = HERE / 'shutdown-https-daemon.mjs'
MOCK = HERE / 'mock-shutdown-client.mjs'
NODE = 'node'
BANNED = [16868, 18468, 19660, 19468, 19662]


def free_port():
    while True:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.bind(('127.0.0.1', 0))
        port = s.getsockname()[1]
        s.close()
        if port > 1024 and port not in BANNED:
            return port


def ps_query(script):
    encoded = base64.b64encode(script.encode('utf-16le')).decode('ascii')
    out = subprocess.run(
        ['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        capture_output=True, text=True, timeout=30
    )
    if out.returncode != 0:
        raise RuntimeError(out.stderr)
    return json.loads(base64.b64decode(out.stdout.strip()).decode('utf8'))


def listener_identity(port):
    script = f"""$ErrorActionPreference='Stop'
$port={port}
$connections=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
$pids=@($connections|ForEach-Object{{[int]$_.OwningProcess}}|Sort-Object -Unique)
$rows=@()
foreach($processId in $pids){{
 $process=Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction SilentlyContinue
 if($process){{
  $created=if($process.CreationDate -is [datetime]){{$process.CreationDate.ToUniversalTime().ToString('o')}}else{{[string]$process.CreationDate}}
  $rows+=[pscustomobject]@{{ProcessId=[int]$process.ProcessId;CreationDate=$created;CommandLine=[string]$process.CommandLine}}
 }}
}}
$result=[pscustomobject]@{{listenerCount=$connections.Count;pids=$pids;processes=$rows}}
[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($result|ConvertTo-Json -Compress -Depth 6)))"""
    return ps_query(script)


def start_holder(port):
    process = subprocess.Popen(
        [NODE, str(HERE / 'hold-port.mjs'), str(port)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
    )
    deadline = time.time() + 15
    while time.time() < deadline:
        try:
            with socket.create_connection(('127.0.0.1', port), timeout=0.5):
                return process
        except OSError:
            if process.poll() is not None:
                raise RuntimeError('holder exited: ' + (process.stdout.read() if process.stdout else ''))
            time.sleep(0.1)
    process.terminate()
    raise RuntimeError('holder did not listen')


def write_manifests(root, start, run):
    (root / 'home').mkdir(parents=True, exist_ok=True)
    (root / 'start.json').write_text(json.dumps(start), encoding='utf8')
    (root / 'run.json').write_text(json.dumps(run), encoding='utf8')


def base_manifests(root, port, identity, home=None, url=None):
    home = str(home if home is not None else root / 'home')
    url = url or f'ws://127.0.0.1:{port}/ws'
    start = {
        'version': 1, 'root': str(root), 'home': home,
        'ports': {'daemon': port, 'hook': port + 1, 'https': port + 2},
        'daemonUrl': url, 'daemonPid': identity['ProcessId'],
        'daemonCreationDate': identity['CreationDate'],
        'daemonCommandLine': identity['CommandLine'],
    }
    run = {
        'version': 1, 'root': str(root), 'home': home,
        'ports': dict(start['ports']), 'daemonUrl': url,
    }
    return start, run


def run_helper(root, name):
    log = BASE / (name + '.probe.json')
    if log.exists():
        log.unlink()
    env = os.environ.copy()
    env['M6_HTTPS_ROOT'] = str(root)
    env['M6_SHUTDOWN_PROBE_LOG'] = str(log)
    output_path = BASE / (name + '.log')
    with open(output_path, 'w', encoding='utf8') as output:
        process = subprocess.run(
            [NODE, '--import', MOCK.as_uri(), str(HELPER)],
            cwd=str(HERE), env=env, stdout=output, stderr=subprocess.STDOUT, timeout=60
        )
    text = output_path.read_text(encoding='utf8', errors='replace')
    probe = None
    if log.exists():
        try:
            probe = json.loads(log.read_text(encoding='utf8'))
        except Exception:
            probe = {'unparsed': True}
    return process.returncode, text, probe


FAKE = {'ProcessId': 399999, 'CreationDate': '2026-01-01T00:00:00.0000000Z', 'CommandLine': 'fake-daemon'}


def main():
    rows = []
    holder = None

    def case(name, start, run, expect_reason=None, expect_ok=False):
        root = BASE / name
        root.mkdir(parents=True, exist_ok=True)
        write_manifests(root, start, run)
        code, text, probe = run_helper(root, name)
        shutdown_called = bool(probe and probe.get('shutdownCalled'))
        if expect_ok:
            passed = code == 0 and shutdown_called and '"ok":true' in text
        else:
            reasons = [expect_reason] if isinstance(expect_reason, str) else list(expect_reason)
            passed = code != 0 and any(('SHUTDOWN_TARGET_REJECTED:' + reason) in text for reason in reasons) and not shutdown_called
        rows.append({
            'name': name, 'passed': passed, 'exit': code,
            'expectedReason': expect_reason, 'expectedOk': expect_ok,
            'shutdownCalled': shutdown_called,
        })
        print(name, 'exit', code, 'pass' if passed else 'FAIL')

    port = free_port()
    s, r = base_manifests(BASE / 'banned-16868', 16868, FAKE, url='ws://127.0.0.1:16868/ws')
    s['ports']['daemon'] = 16868; r['ports'] = dict(s['ports'])
    case('banned-16868', s, r, expect_reason='BANNED_PORT')

    for banned in [18468, 19660, 19468, 19662]:
        p = BASE / f'banned-{banned}'
        s, r = base_manifests(p, banned, FAKE, url=f'ws://127.0.0.1:{banned}/ws')
        s['ports']['daemon'] = banned; r['ports'] = dict(s['ports'])
        case(f'banned-{banned}', s, r, expect_reason='BANNED_PORT')

    p = BASE / 'nonloopback'
    s, r = base_manifests(p, port, FAKE, url=f'ws://unrelated.invalid:{port}/ws')
    case('nonloopback', s, r, expect_reason='HOST_NOT_LOOPBACK')

    p = BASE / 'localhost'
    s, r = base_manifests(p, port, FAKE, url=f'ws://localhost:{port}/ws')
    case('localhost', s, r, expect_reason='HOST_NOT_LOOPBACK')

    p = BASE / 'ipv6'
    s, r = base_manifests(p, port, FAKE, url=f'ws://[::1]:{port}/ws')
    case('ipv6', s, r, expect_reason='HOST_NOT_LOOPBACK')

    p = BASE / 'protocol-wss'
    s, r = base_manifests(p, port, FAKE, url=f'wss://127.0.0.1:{port}/ws')
    case('protocol-wss', s, r, expect_reason='PROTOCOL_NOT_WS')

    p = BASE / 'port-mismatch'
    s, r = base_manifests(p, port, FAKE)
    s['ports']['daemon'] = port + 1; r['ports'] = dict(s['ports'])
    case('port-mismatch', s, r, expect_reason='PORT_NOT_ALLOCATED')

    p = BASE / 'home-mismatch'
    s, r = base_manifests(p, port, FAKE)
    r['home'] = str(p / 'other')
    case('home-mismatch', s, r, expect_reason='HOME_MISMATCH')

    p = BASE / 'home-outside'
    outside = (BASE.parent / 'outside-home').resolve()
    s, r = base_manifests(p, port, FAKE, home=outside)
    case('home-outside', s, r, expect_reason='HOME_OUTSIDE_ROOT')

    holder_port = free_port()
    holder = start_holder(holder_port)
    actual = listener_identity(holder_port)['processes'][0]
    p = BASE / 'listener-not-daemon'
    s, r = base_manifests(p, holder_port, FAKE)
    case('listener-not-daemon', s, r, expect_reason=('LISTENER_NOT_DAEMON', 'LISTENER_CHAIN_BROKEN', 'LISTENER_CHAIN_TOO_DEEP', 'LISTENER_IDENTITY_MISMATCH'))

    p = BASE / 'valid-target'
    s, r = base_manifests(p, holder_port, actual)
    case('valid-target', s, r, expect_ok=True)

    if holder is not None:
        holder.terminate()
        try:
            holder.wait(timeout=10)
        except subprocess.TimeoutExpired:
            holder.kill()

    passed = sum(1 for row in rows if row['passed'])
    result = {'passed': passed == len(rows), 'total': len(rows), 'passedCount': passed, 'cases': rows}
    (BASE / 'result.json').write_text(json.dumps(result, indent=2), encoding='utf8')
    print(json.dumps({'total': len(rows), 'passed': passed, 'failed': [r['name'] for r in rows if not r['passed']]}))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
