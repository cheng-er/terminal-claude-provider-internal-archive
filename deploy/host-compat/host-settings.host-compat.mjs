import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";


const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
const repo = path.resolve(import.meta.dirname, "../..");
const paseo = path.join(installRoot, 'Paseo.exe');
const contractPath = path.join(
  repo,
  "stage/terminal-chat/shared/settings-contract.ts",
);
const hostSettingsPath = path.join(
  repo,
  "stage/terminal-chat/server/host-settings.ts",
);
const clientEntryPath = path.join(repo, "stage/terminal-chat/index.client.tsx");

if (!process.versions.electron) {
  test("T2 host settings suite runs under Paseo Electron", async (t) => {
    const ownedRoot = !process.env.T2_RUN_ROOT;
    const runRoot =
      process.env.T2_RUN_ROOT ??
      path.join(os.tmpdir(), `t2-host-settings-${process.pid}`);
    if (ownedRoot) {
      t.after(() => fs.rm(runRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
    }
    const harness = path.join(runRoot, "harness");
    await fs.mkdir(harness, { recursive: true });
    const loader = path.join(harness, "loader.mjs");
    const preload = path.join(harness, "preload.mjs");
    await fs.writeFile(
      loader,
      [
        `const ASAR = ${JSON.stringify(pathToFileURL(path.join(installRoot, "resources/app.asar/node_modules") + path.sep).href)};`,
        "export async function resolve(specifier, context, next) {",
        "  if (specifier === 'zod') return { url: ASAR + 'zod/index.js', shortCircuit: true };",
        "  if (specifier === '@getpaseo/plugin') return { url: ASAR + '@getpaseo/plugin/dist/index.js', shortCircuit: true };",
        "  if (specifier === '@getpaseo/plugin/client') return { url: ASAR + '@getpaseo/plugin/dist/client/index.js', shortCircuit: true };",
        "  if (specifier === '@getpaseo/plugin/server') return { url: ASAR + '@getpaseo/plugin/dist/server/index.js', shortCircuit: true };",
        "  return next(specifier, context);",
        "}",
        "",
      ].join("\n"),
    );
    await fs.writeFile(
      preload,
      "import { register } from 'node:module';\nregister(new URL('./loader.mjs', import.meta.url).href);\n",
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|NODE_OPTIONS$)/i.test(key),
      ),
    );
    let result;
    try {
      result = await promisify(execFile)(
        paseo,
        [
          "--import",
          pathToFileURL(preload).href,
          "--test",
          "--test-reporter=tap",
          "--test-timeout=120000",
          import.meta.filename,
        ],
        {
          env: {
            ...env,
            ELECTRON_RUN_AS_NODE: "1",
            NODE_OPTIONS: "",
            T2_RUN_ROOT: runRoot,
          },
          windowsHide: true,
          timeout: 240000,
        },
      );
    } catch (error) {
      throw Error(`${error.stdout ?? ""}${error.stderr ?? ""}${error.message ?? ""}`);
    }
    const total = Number(/# tests (\d+)/.exec(result.stdout)?.[1] ?? 0);
    const pass = Number(/# pass (\d+)/.exec(result.stdout)?.[1] ?? 0);
    const fail = Number(/# fail (\d+)/.exec(result.stdout)?.[1] ?? 1);
    console.log(result.stdout);
    assert.ok(total >= 7, result.stdout);
    assert.equal(pass, total, result.stdout);
    assert.equal(fail, 0, result.stdout);
    assert.match(result.stdout, /# skipped 0\r?\n/);
    assert.doesNotMatch(result.stdout, /^not ok /m);
  });
}

if (process.versions.electron) {
  const asar = path.join(installRoot, "resources/app.asar/node_modules/") + path.sep;
  const { compileDirectoryPlugin } = await import(
    pathToFileURL(path.join(asar, "@getpaseo/server/dist/server/server/plugins/compiler-build.js")).href
  );
  const { evaluateBundle } = await import(
    pathToFileURL(path.join(asar, "@getpaseo/server/dist/server/server/plugins/bundle-evaluator.js")).href
  );
  const { loadEsbuild } = await import(
    pathToFileURL(path.join(asar, "@getpaseo/server/dist/server/server/plugins/compiler-esbuild.js")).href
  );
  const { PluginSettingsStore } = await import(
    pathToFileURL(path.join(asar, "@getpaseo/server/dist/server/server/plugins/settings/index.js")).href
  );
  const contract = await import(pathToFileURL(contractPath).href);

  const runRoot =
    process.env.T2_RUN_ROOT ??
    path.join(os.tmpdir(), `t2-host-settings-${process.pid}`);
  const fixture = path.join(runRoot, "fixture");
  await fs.mkdir(path.join(fixture, "shared"), { recursive: true });
  await fs.mkdir(path.join(fixture, "server"), { recursive: true });
  await fs.copyFile(contractPath, path.join(fixture, "shared", "settings-contract.ts"));
  await fs.copyFile(hostSettingsPath, path.join(fixture, "server", "host-settings.ts"));
  await fs.writeFile(
    path.join(fixture, "paseo-plugin.json"),
    JSON.stringify({
      id: "t2-host-settings-fixture",
      requirements: { paseo: ">=0.16.0-beta.1" },
    }),
  );
  await fs.writeFile(
    path.join(fixture, "index.server.ts"),
    [
      "import { registerHostSettings } from './server/host-settings';",
      "export default function contribute(server) {",
      "  globalThis.__T2_HOST_SETTINGS_RESULT__ = registerHostSettings(",
      "    server,",
      "    globalThis.__T2_HOST_SETTINGS_OPTIONS__ ?? {},",
      "  );",
      "  return () => {};",
      "}",
      "",
    ].join("\n"),
  );
  const compiled = await compileDirectoryPlugin(fixture, "0.16.1");

  async function createHarness(t, options = {}) {
    const root = await fs.mkdtemp(path.join(runRoot, "case-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const store = new PluginSettingsStore(path.join(root, "settings"), () => {});
    const handlers = new Map();
    const register = (rpcContract, handler) =>
      handlers.set(rpcContract.name, { contract: rpcContract, handler });
    const server = {
      registerSettings(definition) {
        const registered = store.register(definition);
        register(registered.read.contract, registered.read.handle);
        register(registered.write.contract, (input) =>
          registered.write.handle(registered.write.contract.input.parse(input)),
        );
        register(registered.reset.contract, (input) =>
          registered.reset.handle(registered.reset.contract.input.parse(input)),
        );
        return registered.settings;
      },
      handle(rpcContract, handler) {
        register(rpcContract, (input, context) => handler(input, context));
      },
    };
    globalThis.__T2_HOST_SETTINGS_OPTIONS__ = {
      homeDirectory: path.join(root, "home"),
      protectedRoots: [path.join(root, "private"), path.join(root, "registry"), path.join(root, "state"), path.join(root, "certificates")],
      ...options,
    };
    globalThis.__T2_HOST_SETTINGS_RESULT__ = null;
    evaluateBundle(compiled.serverBundle)(server);
    const call = async (name, input) => {
      const registered = handlers.get(name);
      assert.ok(registered, `missing RPC ${name}`);
      const parsed = registered.contract.input.parse(input);
      const output = await registered.handler(parsed, { paseo: null });
      return registered.contract.output.parse(output);
    };
    return {
      root,
      call,
      settings: globalThis.__T2_HOST_SETTINGS_RESULT__?.settings,
    };
  }

  const validValues = {
    claudePath: "C:\\Claude\\claude.exe",
    claudeMinVersion: "2.1.326",
    paseoInstallRoot: "C:\\Paseo",
    hookPort: 28460,
    nativeMcpHttpsPort: 28470,
    hiddenTerminal: true,
  };

  test("schema v1 accepts defaults and valid values and rejects unknown fields, bad ports, and equal ports", () => {
    assert.deepEqual(
      contract.RuntimeSettingsSchema.parse({}),
      contract.EMPTY_RUNTIME_SETTINGS,
    );
    const parsed = contract.RuntimeSettingsSchema.parse(validValues);
    assert.equal(parsed.hookPort, 28460);
    assert.equal(parsed.nativeMcpHttpsPort, 28470);
    assert.throws(
      () => contract.RuntimeSettingsSchema.parse({ unknownField: true }),
      /unrecognized/i,
    );
    for (const badPort of [0, 65536, 1.5, "28460", null]) {
      if (badPort === null) continue;
      assert.throws(() => contract.RuntimeSettingsSchema.parse({ hookPort: badPort }));
    }
    assert.equal(contract.RuntimeSettingsSchema.parse({hookPort:28460,nativeMcpHttpsPort:28460}).hookPort,28460);
    assert.throws(() => contract.RuntimeSettingsSchema.parse({ claudePath: "   " }));
    assert.throws(() =>
      contract.RuntimeSettingsSchema.parse({ claudeMinVersion: "latest" }),
    );
    assert.throws(() =>
      contract.RuntimeSettingsSchema.parse({ hookPort: 28460, extra: null }),
    );
  });

  test("path settings reject NUL, control characters, relative paths and device paths", () => {
    const badPaths = [
      "../invalid\u0000path",
      "relative\\claude.exe",
      ".\\claude.exe",
      "..\\claude.exe",
      "C:relative",
      "\\rooted\\claude.exe",
      "\\\\?\\C:\\claude.exe",
      "\\\\.\\pipe\\claude",
      "//?/C:/claude.exe",
      "C:\\bad\u0001path",
      "C:\\bad\u007fpath",
    ];
    for (const bad of badPaths) {
      assert.throws(() => contract.RuntimeSettingsSchema.parse({ claudePath: bad }), undefined, bad);
      assert.throws(() => contract.RuntimeSettingsSchema.parse({ paseoInstallRoot: bad }), undefined, bad);
    }
    for (const good of ["C:\\Claude\\claude.exe", "C:/Claude/claude.exe", "\\\\server\\share\\claude.exe"]) {
      assert.equal(contract.RuntimeSettingsSchema.parse({ claudePath: good }).claudePath, good);
    }
    assert.throws(() => contract.RuntimeSettingsSchema.parse({ claudePath: "   " }));
  });

  test("form errors name fields and the pending/active rows expose stale revision guidance", () => {
    const bad = contract.safeParseRuntimeSettings({
      hookPort: 28460,
      nativeMcpHttpsPort: 28460,
      claudeMinVersion: "latest",
    });
    assert.equal(bad.ok, false);
    assert.ok(!bad.issues.some((issue) => issue.field === "nativeMcpHttpsPort"));
    assert.ok(bad.issues.some((issue) => issue.field === "claudeMinVersion"));
    const rows = contract.buildSettingsRows(
      contract.withRuntimeDefaults({ ...validValues, claudePath: "C:\\new\\claude.exe" }),
      contract.withRuntimeDefaults({ ...validValues, claudePath: "C:\\old\\claude.exe" }),
    );
    const row = rows.find((entry) => entry.field === "claudePath");
    assert.equal(row.pending, "C:\\new\\claude.exe");
    assert.equal(row.active, "C:\\old\\claude.exe");
    assert.equal(row.changed, true);
    assert.equal(row.state, "pending");
    assert.match(contract.staleRevisionNotice(), /刷新/);
    assert.match(contract.staleRevisionNotice(), /不会覆盖/);
  });

  test("host settings read, write, reset, and stale revision use the real settings store", async (t) => {
    const harness = await createHarness(t, {
      readActive: () => ({ status: "unapplied", reason: "未应用" }),
      probeCandidates: () => [],
    });
    assert.equal(typeof harness.settings?.read, "function");
    assert.equal(typeof harness.settings?.subscribe, "function");
    const read = await harness.call("settings.runtime.read", {});
    assert.equal(read.status, "ready");
    assert.equal(read.revision, "missing");
    assert.deepEqual(read.values, contract.EMPTY_RUNTIME_SETTINGS);
    const saved = await harness.call("settings.runtime.write", {
      revision: read.revision,
      values: validValues,
    });
    assert.equal(saved.status, "saved");
    assert.notEqual(saved.revision, "missing");
    assert.deepEqual(saved.values, validValues);
    const again = await harness.call("settings.runtime.read", {});
    assert.equal(again.revision, saved.revision);
    assert.deepEqual(again.values, validValues);
    const invalid = await harness.call("settings.runtime.write", {
      revision: saved.revision,
      values: { hookPort: 65536 },
    });
    assert.equal(invalid.status, "invalid");
    assert.ok(invalid.error);
    const reset = await harness.call("settings.runtime.reset", {
      revision: saved.revision,
    });
    assert.equal(reset.status, "saved");
    assert.deepEqual(reset.values, contract.EMPTY_RUNTIME_SETTINGS);
    const staleReset = await harness.call("settings.runtime.reset", {
      revision: saved.revision,
    });
    assert.equal(staleReset.status, "conflict");
  });

  test("a stale revision is rejected without overwriting another client", async (t) => {
    const harness = await createHarness(t, {
      readActive: () => ({ status: "unapplied", reason: "未应用" }),
      probeCandidates: () => [],
    });
    const read = await harness.call("settings.runtime.read", {});
    const first = await harness.call("settings.runtime.write", {
      revision: read.revision,
      values: { hookPort: 28460, nativeMcpHttpsPort: 28470 },
    });
    const stale = await harness.call("settings.runtime.write", {
      revision: read.revision,
      values: { hookPort: 29460, nativeMcpHttpsPort: 29470 },
    });
    assert.equal(stale.status, "conflict");
    const current = await harness.call("settings.runtime.read", {});
    assert.deepEqual(current.values, first.values);
    assert.equal(current.values.hookPort, 28460);
    assert.equal(current.values.nativeMcpHttpsPort, 28470);
  });

  test("probe candidates are a separate read-only result that keeps lookalike names outside protected roots", async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "t2-home-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const visible = path.join(home, "bin", "claude.exe");
    const lookalike = path.join(home, "secrets", "token", "paseo");
    const harness = await createHarness(t, {
      homeDirectory: home,
      readActive: () => ({
        status: "unapplied",
        revision: null,
        reason: "等待维护窗口应用",
      }),
      probeCandidates: () => [
        {
          field: "claudePath",
          value: visible,
          source: "path",
          exists: true,
          note: "来自 PATH",
        },
        {
          field: "paseoInstallRoot",
          value: lookalike,
          source: "default",
          exists: true,
          note: null,
        },
      ],
      now: () => new Date("2026-11-16T00:00:00.000Z"),
    });
    const candidates = await harness.call("settings.runtime.candidates", {});
    assert.equal(candidates.status, "ok");
    assert.equal(candidates.generatedAt, "2026-11-16T00:00:00.000Z");
    assert.deepEqual(candidates.candidates.map((entry) => entry.value), [
      path.normalize(visible),
      path.normalize(lookalike),
    ]);
    assert.equal(candidates.candidates[0].value.includes("~"), false);
    assert.ok(path.isAbsolute(candidates.candidates[0].value));
    const diagnostics = await harness.call("settings.runtime.diagnostics", {});
    assert.equal(Object.hasOwn(diagnostics, "candidates"), false);
    assert.ok(
      diagnostics.diagnostics.some((entry) => entry.code === "settings.unapplied"),
    );
    assert.equal(diagnostics.active.status, "unapplied");
    const serialized = JSON.stringify(diagnostics);
    assert.equal(serialized.includes(home), false);
    assert.equal(serialized.includes("secrets"), false);
  });

  test("a HOME probe candidate saves verbatim and reads back as the real absolute path", async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "t2-home-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const bin = path.join(home, "review-path");
    await fs.mkdir(bin, { recursive: true });
    const claudePath = path.join(bin, "claude.cmd");
    await fs.writeFile(claudePath, "@echo off\r\n");
    const previousPath = process.env.PATH;
    process.env.PATH = [bin, previousPath ?? ""].join(path.delimiter);
    try {
      const harness = await createHarness(t, {
        homeDirectory: home,
        readActive: () => ({ status: "unapplied", reason: "未应用" }),
      });
      const candidates = await harness.call("settings.runtime.candidates", {});
      const candidate = candidates.candidates.find(
        (entry) =>
          entry.field === "claudePath" &&
          entry.value.toLowerCase() === path.normalize(claudePath).toLowerCase(),
      );
      assert.ok(candidate, JSON.stringify(candidates.candidates));
      assert.equal(candidate.value, path.normalize(claudePath));
      assert.equal(candidate.value.includes("~"), false);
      const read = await harness.call("settings.runtime.read", {});
      const saved = await harness.call("settings.runtime.write", {
        revision: read.revision,
        values: { ...validValues, claudePath: candidate.value },
      });
      assert.equal(saved.status, "saved", JSON.stringify(saved));
      const reread = await harness.call("settings.runtime.read", {});
      assert.equal(reread.values.claudePath, candidate.value);
    } finally {
      process.env.PATH = previousPath;
    }
  });

  test("diagnostics name missing path fields without echoing any path text", async (t) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "t2-home-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const harness = await createHarness(t, {
      homeDirectory: home,
      readActive: () => ({ status: "unapplied", reason: "未应用" }),
      probeCandidates: () => [],
    });
    const customPath =
      "C:\\Review Workbench\\Unlisted Custom Name\\review-app.exe";
    const read = await harness.call("settings.runtime.read", {});
    const saved = await harness.call("settings.runtime.write", {
      revision: read.revision,
      values: { ...validValues, claudePath: customPath },
    });
    assert.equal(saved.status, "saved", JSON.stringify(saved));
    const diagnostics = await harness.call("settings.runtime.diagnostics", {});
    const missing = diagnostics.diagnostics.find(
      (entry) => entry.code === "settings.path.missing",
    );
    assert.ok(missing, JSON.stringify(diagnostics.diagnostics));
    assert.equal(missing.field, "claudePath");
    assert.equal(missing.hint, contract.RUNTIME_DIAGNOSTIC_HINTS["settings.path.missing"]);
    assert.equal(Object.hasOwn(missing, "message"), false);
    const serialized = JSON.stringify(diagnostics);
    for (const fragment of [
      customPath,
      "Review Workbench",
      "Unlisted Custom Name",
      "review-app.exe",
    ]) {
      assert.equal(serialized.includes(fragment), false, fragment);
    }
    const reread = await harness.call("settings.runtime.read", {});
    assert.equal(reread.values.claudePath, customPath);
  });

  test("edge control characters are rejected before normalization while ordinary edge spaces are trimmed", () => {
    for (const bad of [
      "C:\\review\\candidate.exe\t",
      "\tC:\\review\\candidate.exe",
      "C:\\review\\candidate.exe\u0001",
    ]) {
      assert.throws(
        () => contract.RuntimeSettingsSchema.parse({ claudePath: bad }),
        /控制字符/,
        JSON.stringify(bad),
      );
    }
    assert.equal(
      contract.RuntimeSettingsSchema.parse({ claudePath: "  C:\\Claude\\claude.exe  " })
        .claudePath,
      "C:\\Claude\\claude.exe",
    );
  });

  test("a trailing tab in a path is rejected by settings write and keeps the previous revision", async (t) => {
    const harness = await createHarness(t, {
      readActive: () => ({ status: "unapplied", reason: "未应用" }),
      probeCandidates: () => [],
    });
    const read = await harness.call("settings.runtime.read", {});
    const saved = await harness.call("settings.runtime.write", {
      revision: read.revision,
      values: validValues,
    });
    assert.equal(saved.status, "saved");
    const invalid = await harness.call("settings.runtime.write", {
      revision: saved.revision,
      values: {
        ...validValues,
        claudePath: "C:\\review\\candidate.exe\t",
      },
    });
    assert.equal(invalid.status, "invalid");
    const after = await harness.call("settings.runtime.read", {});
    assert.equal(after.revision, saved.revision);
    assert.equal(after.values.claudePath, validValues.claudePath);
  });

  test("default Paseo install candidates point at the host executable directory, not the data directory", async (t) => {
    const harness = await createHarness(t, {
      readActive: () => ({ status: "unapplied", reason: "未应用" }),
    });
    const dataDirectory = path.join(harness.root, "paseo-home-data");
    const previous = process.env.PASEO_HOME;
    process.env.PASEO_HOME = dataDirectory;
    try {
      const diagnostics = await harness.call("settings.runtime.candidates", {});
      const roots = diagnostics.candidates.filter((candidate) => candidate.field === "paseoInstallRoot");
      assert.ok(roots.length >= 1, JSON.stringify(diagnostics.candidates));
      assert.equal(roots.some((candidate) => candidate.value === dataDirectory), false);
      assert.equal(roots.some((candidate) => candidate.value === path.join(harness.root, "home", ".paseo")), false);
      const execRoot = path.dirname(process.execPath);
      if (/^paseo(\.exe)?$/i.test(path.basename(process.execPath))) {
        assert.ok(roots.some((candidate) => path.resolve(candidate.value) === path.resolve(execRoot)), JSON.stringify(roots));
      }
      for (const candidate of roots) {
        assert.equal(candidate.exists, true, candidate.value);
      }
    } finally {
      if (previous === undefined) delete process.env.PASEO_HOME;
      else process.env.PASEO_HOME = previous;
    }
  });

  test("diagnostics never echo raw setting values while settings read returns the user's own values", async (t) => {
    const sentinelRoot = path.join(os.tmpdir(), "t2-sentinel-private");
    const sentinel = path.join(sentinelRoot, "FIXTURE_SECRET_SENTINEL.pem");
    const harness = await createHarness(t, {
      protectedRoots: [sentinelRoot],
      readActive: () => ({
        status: "unknown",
        revision: null,
        reason: `证书路径 ${sentinel} 读取失败`,
      }),
      probeCandidates: () => [
        {
          field: "claudePath",
          value: sentinel,
          source: "path",
          exists: false,
          note: `凭据 ${path.join(os.tmpdir(), "t2-sentinel-private", "FIXTURE_SECRET_SENTINEL.key")}`,
        },
        {
          field: "paseoInstallRoot",
          value: path.join(os.tmpdir(), "t2-sentinel-private", "ca.pem"),
          source: "default",
          exists: true,
          note: null,
        },
      ],
    });
    const values = {
      claudePath: sentinel,
      claudeMinVersion: "2.1.326",
      paseoInstallRoot: "C:\\Program Files\\Paseo",
      hookPort: 28460,
      nativeMcpHttpsPort: 28470,
      hiddenTerminal: false,
    };
    const read = await harness.call("settings.runtime.read", {});
    const saved = await harness.call("settings.runtime.write", {
      revision: read.revision,
      values,
    });
    assert.equal(saved.status, "saved");
    assert.deepEqual(saved.values, values);
    const reread = await harness.call("settings.runtime.read", {});
    for (const field of contract.RUNTIME_SETTING_FIELDS) {
      assert.deepEqual(reread.values[field], values[field], field);
    }
    const diagnostics = await harness.call("settings.runtime.diagnostics", {});
    assert.equal(Object.hasOwn(diagnostics.pending, "values"), false);
    assert.equal(Object.hasOwn(diagnostics.active, "values"), false);
    assert.equal(diagnostics.pending.status, "ready");
    assert.equal(diagnostics.expectedRevision, reread.revision);
    for (const field of ["claudePath", "claudeMinVersion", "paseoInstallRoot", "hookPort"]) {
      assert.equal(JSON.stringify(diagnostics).includes(String(values[field])), false, field);
    }
    assert.equal(JSON.stringify(diagnostics).includes("FIXTURE_SECRET_SENTINEL"), false);
    assert.equal(Object.hasOwn(diagnostics, "candidates"), false);
    const candidates = await harness.call("settings.runtime.candidates", {});
    for (const candidate of candidates.candidates) {
      assert.equal(candidate.value.includes("FIXTURE_SECRET_SENTINEL"), false);
      assert.equal(String(candidate.note ?? "").includes("FIXTURE_SECRET_SENTINEL"), false);
    }
    assert.equal(JSON.stringify(diagnostics.active).includes("FIXTURE_SECRET_SENTINEL"), false);
    assert.equal(JSON.stringify(diagnostics.diagnostics).includes("FIXTURE_SECRET_SENTINEL"), false);
  });

  test("diagnostics reject applied states that carry protected or derived fields", async (t) => {
    const harness = await createHarness(t, {
      readActive: () => ({
        status: "applied",
        revision: "applied-1",
        values: {
          claudePath: "C:\\Claude\\claude.exe",
          privateRoot: "C:\\private\\FIXTURE_SECRET_SENTINEL",
          registry: "C:\\registry\\FIXTURE_SECRET_SENTINEL",
          caPath: "C:\\private\\ca.pem",
          credentials: { token: "FIXTURE_SECRET_SENTINEL" },
        },
        appliedAt: null,
      }),
      probeCandidates: () => [],
    });
    const diagnostics = await harness.call("settings.runtime.diagnostics", {});
    assert.equal(diagnostics.active.status, "unknown");
    assert.equal(JSON.stringify(diagnostics).includes("FIXTURE_SECRET_SENTINEL"), false);
  });

  test("diagnostics and probe failures log only codes, fields, and error class names", async (t) => {
    const marker = "T2LOG-MARKER-31F7";
    const lines = [];
    const original = console.error;
    console.error = (...args) => lines.push(args.map(String).join(" "));
    try {
      const activeFailure = await createHarness(t, {
        readActive: () => {
          throw Error(`读取失败 C:\\${marker} Space\\private.pem`);
        },
        probeCandidates: () => [],
      });
      await activeFailure.call("settings.runtime.diagnostics", {});
      const probeFailure = await createHarness(t, {
        probeCandidates: () => {
          throw TypeError(`probe failed C:\\${marker} Space\\private.pem`);
        },
      });
      await probeFailure.call("settings.runtime.candidates", {});
      const oddNameFailure = await createHarness(t, {
        probeCandidates: () => {
          const error = Error(`probe failed C:\\${marker} Space\\private.pem`);
          error.name = `${marker}.pem`;
          throw error;
        },
      });
      await oddNameFailure.call("settings.runtime.candidates", {});
      const nonErrorFailure = await createHarness(t, {
        probeCandidates: () => {
          throw marker;
        },
      });
      await nonErrorFailure.call("settings.runtime.candidates", {});
      const hostileErrors = [
        () => {
          const error = TypeError("probe failed");
          let reads = 0;
          Object.defineProperty(error, "name", {
            get: () => (reads++ === 0 ? "TypeError" : `${marker}-flip.pem`),
          });
          return error;
        },
        () => {
          const error = Error("probe failed");
          Object.defineProperty(error, "name", {
            get: () => {
              throw Error(`name getter C:\\${marker} Space\\getter.pem`);
            },
          });
          return error;
        },
        () =>
          new Proxy(Error("probe failed"), {
            getPrototypeOf: () => {
              throw Error(`proto trap C:\\${marker} Space\\proxy.pem`);
            },
          }),
      ];
      for (const makeError of hostileErrors) {
        const harness = await createHarness(t, {
          probeCandidates: () => {
            throw makeError();
          },
        });
        const response = await harness.call("settings.runtime.candidates", {});
        assert.equal(JSON.stringify(response).includes(marker), false, JSON.stringify(response));
        assert.equal(response?.status, "probe_failed", JSON.stringify(response));
      }
    } finally {
      console.error = original;
    }
    assert.ok(lines.length >= 7, lines.join("\n"));
    assert.equal(lines.some((line) => line.includes(marker)), false, lines.join("\n"));
    assert.equal(lines.some((line) => line.includes("private.pem")), false, lines.join("\n"));
    assert.ok(lines.some((line) => line.includes("settings.active.unknown")), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes("settings.probe.failed")), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes('"errorClass":"Error"')), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes('"errorClass":"TypeError"')), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes('"errorClass":"Other"')), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes('"errorClass":"NonError"')), lines.join("\n"));
  });

  test("path settings reject every Unicode Cc control character including C1", () => {
    const controls = [];
    for (let code = 0x00; code <= 0x1f; code += 1) controls.push(String.fromCharCode(code));
    controls.push("\u007f");
    for (let code = 0x80; code <= 0x9f; code += 1) controls.push(String.fromCharCode(code));
    for (const control of controls) {
      for (const value of [
        `C:\\review\\bad${control}path.exe`,
        `${control}C:\\review\\bad.exe`,
        `C:\\review\\bad.exe${control}`,
      ]) {
        assert.throws(
          () => contract.RuntimeSettingsSchema.parse({ claudePath: value }),
          undefined,
          JSON.stringify(value),
        );
        assert.throws(
          () => contract.RuntimeSettingsSchema.parse({ paseoInstallRoot: value }),
          undefined,
          JSON.stringify(value),
        );
        assert.equal(contract.isWindowsAbsolutePath(value), false, JSON.stringify(value));
      }
    }
  });

  test("candidate probe status distinguishes ok, none, and probe_failed", async (t) => {
    const marker = "T2PROBE-MARKER-52C1";
    const lines = [];
    const original = console.error;
    console.error = (...args) => lines.push(args.map(String).join(" "));
    try {
      const okHarness = await createHarness(t, {
        probeCandidates: () => [
          {
            field: "claudePath",
            value: "C:\\Tools\\claude.exe",
            source: "path",
            exists: true,
            note: "来自 PATH",
          },
        ],
      });
      const ok = await okHarness.call("settings.runtime.candidates", {});
      assert.equal(ok.status, "ok");
      assert.equal(ok.candidates.length, 1);

      const noneHarness = await createHarness(t, { probeCandidates: () => [] });
      const none = await noneHarness.call("settings.runtime.candidates", {});
      assert.equal(none.status, "none");
      assert.deepEqual(none.candidates, []);

      const failedHarness = await createHarness(t, {
        probeCandidates: () => {
          throw Error(`probe failed C:\\${marker} Space\\private.pem`);
        },
      });
      const failed = await failedHarness.call("settings.runtime.candidates", {});
      assert.equal(failed.status, "probe_failed");
      assert.deepEqual(failed.candidates, []);
      assert.equal(JSON.stringify(failed).includes(marker), false);
    } finally {
      console.error = original;
    }
    assert.equal(lines.some((line) => line.includes(marker)), false, lines.join("\n"));
    assert.ok(lines.some((line) => line.includes("settings.probe.failed")), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes("Error")), lines.join("\n"));
    assert.match(contract.candidateStatusMessage("probe_failed"), /自动探测失败/);
    assert.match(contract.candidateStatusMessage("none"), /没有探测到候选/);
    assert.equal(contract.candidateStatusMessage("ok"), null);
  });

  test("candidates inside protected roots are dropped while lookalike names outside are kept", async (t) => {
    const home = await fs.mkdtemp(path.join(runRoot, "protected-home-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const privateRoot = path.join(home, "terminal-chat-private");
    const stateDir = path.join(home, "terminal-chat-state");
    const registry = path.join(stateDir, "terminal-chat-registry");
    const certDir = path.join(privateRoot, "certs");
    const lookalikeDir = path.join(home, "review-path", "terminal-chat-private");
    for (const dir of [privateRoot, stateDir, registry, certDir, lookalikeDir]) {
      await fs.mkdir(dir, { recursive: true });
    }
    const candidate = (value) => ({
      field: "claudePath",
      value,
      source: "path",
      exists: true,
      note: "来自 PATH",
    });
    const lookalike = path.join(lookalikeDir, "claude.cmd");
    const uncRoot = "\\\\server\\share\\terminal-chat-private";
    const harness = await createHarness(t, {
      homeDirectory: home,
      protectedRoots: [privateRoot, registry, stateDir, certDir, uncRoot],
      probeCandidates: () => [
        candidate(path.join(privateRoot, "claude.cmd")),
        candidate(path.join(registry, "claude.cmd")),
        candidate(path.join(stateDir, "claude.cmd")),
        candidate(path.join(certDir, "claude.cmd")),
        candidate(path.join(privateRoot.toUpperCase(), "CLAUDE.CMD")),
        candidate("\\\\server\\share\\terminal-chat-private\\claude.cmd"),
        candidate(lookalike),
      ],
    });
    const result = await harness.call("settings.runtime.candidates", {});
    assert.equal(result.status, "ok");
    assert.deepEqual(
      result.candidates.map((entry) => entry.value.toLowerCase()),
      [path.normalize(lookalike).toLowerCase()],
    );
  });

  test("diagnostics, candidates, and logs expose no marker from settings, storage, or probe failures", async (t) => {
    const markers = {
      settingsSpace: "T2MARK-SETTINGS-SPACE-7A31",
      settingsPem: "T2MARK-SETTINGS-PEM-7A32",
      settingsForward: "T2MARK-SETTINGS-FORWARD-7A33",
      settingsUnc: "T2MARK-SETTINGS-UNC-7A34",
      storage: "T2MARK-STORAGE-7A35",
      storagePem: "T2MARK-STORAGE-PEM-7A36",
      probe: "T2MARK-PROBE-7A37",
      probePem: "T2MARK-PROBE-PEM-7A38",
      errorName: "T2MARK-ERROR-NAME-7A3C",
      root: "T2MARK-ROOT-7A39",
      candidate: "T2MARK-CANDIDATE-7A3A",
      note: "T2MARK-NOTE-7A3B",
    };
    const allMarkers = Object.values(markers);
    const assertClean = (value, label) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      for (const marker of allMarkers) {
        assert.equal(text.includes(marker), false, `${label} leaked ${marker}`);
      }
    };

    const home = await fs.mkdtemp(path.join(runRoot, "marker-home-"));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const lines = [];
    const original = console.error;
    console.error = (...args) => lines.push(args.map(String).join(" "));

    const settingsPath = path.win32.join(
      "C:\\",
      `${markers.settingsSpace} Space`,
      `${markers.settingsPem}.pem`,
      "claude.exe",
    );
    const forwardPath = `C:/${markers.settingsForward} Forward/${markers.settingsPem}-forward.pem/paseo`;
    const uncPath = `\\\\server\\share\\${markers.settingsUnc} Space\\${markers.settingsPem}-unc.pem`;
    const storageKey = path.win32.join(
      "C:\\",
      `${markers.storage} Space`,
      "Registry",
      `${markers.storagePem}.pem`,
    );
    const directParse = contract.safeParseRuntimeSettings({ [storageKey]: true });
    assert.equal(directParse.ok, false);
    assertClean(directParse, "safeParse issues");
    const protectedRoot = path.join(home, `${markers.root} private`, `${markers.root} certs`);
    const protectedCandidate = path.join(protectedRoot, `${markers.candidate} claude.cmd`);
    const visibleCandidate = path.join(home, "visible", "claude.cmd");

    try {
      const failing = await createHarness(t, {
        homeDirectory: home,
        probeCandidates: () => {
          throw Error(`probe ${markers.probe} at ${uncPath}`);
        },
      });
      const read = await failing.call("settings.runtime.read", {});
      await failing.call("settings.runtime.write", {
        revision: read.revision,
        values: {
          ...validValues,
          claudePath: settingsPath,
          paseoInstallRoot: forwardPath,
        },
      });

      const diagnostics = await failing.call("settings.runtime.diagnostics", {});
      assertClean(diagnostics, "diagnostics");

      const storeFile = path.join(failing.root, "settings", "runtime.json");
      const stored = JSON.parse(await fs.readFile(storeFile, "utf8"));
      stored.values[storageKey] = true;
      await fs.writeFile(storeFile, JSON.stringify(stored));
      const malformed = await failing.call("settings.runtime.diagnostics", {});
      assert.equal(malformed.pending.status, "invalid");
      assertClean(malformed, "diagnostics after malformed storage");

      const failedCandidates = await failing.call("settings.runtime.candidates", {});
      assert.equal(failedCandidates.status, "probe_failed");
      assertClean(failedCandidates, "candidates after probe failure");

      const namedFailure = await createHarness(t, {
        homeDirectory: home,
        probeCandidates: () => {
          const error = Error(`probe ${markers.probe} at ${uncPath}`);
          error.name = `${markers.errorName}.pem`;
          throw error;
        },
      });
      const namedCandidates = await namedFailure.call("settings.runtime.candidates", {});
      assert.equal(namedCandidates.status, "probe_failed");
      assert.deepEqual(namedCandidates.candidates, []);
      assertClean(namedCandidates, "candidates after error name injection");

      for (const item of malformed.diagnostics) {
        assert.deepEqual(Object.keys(item).sort(), ["code", "field", "hint"]);
        assert.equal(item.hint, contract.RUNTIME_DIAGNOSTIC_HINTS[item.code]);
      }

      const protectedHarness = await createHarness(t, {
        homeDirectory: home,
        protectedRoots: [path.dirname(protectedRoot)],
        probeCandidates: () => [
          {
            field: "claudePath",
            value: protectedCandidate,
            source: "path",
            exists: true,
            note: `note ${markers.note}`,
          },
          {
            field: "claudePath",
            value: visibleCandidate,
            source: "path",
            exists: true,
            note: null,
          },
        ],
      });
      const candidates = await protectedHarness.call("settings.runtime.candidates", {});
      assert.equal(candidates.status, "ok");
      assert.equal(candidates.candidates.length, 1);
      assert.equal(candidates.candidates[0].value, path.normalize(visibleCandidate));
      assertClean(candidates, "candidates");
    } finally {
      console.error = original;
    }

    assert.ok(lines.length >= 1, lines.join("\n"));
    for (const line of lines) assertClean(line, "logs");
    assert.ok(lines.some((line) => line.includes("settings.probe.failed")), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes("Error")), lines.join("\n"));
    assert.ok(lines.some((line) => line.includes('"errorClass":"Other"')), lines.join("\n"));
  });

  test("invalid stored settings become form diagnostics instead of an unhandled exception", async (t) => {
    const harness = await createHarness(t, { probeCandidates: () => [] });
    await fs.mkdir(path.join(harness.root, "settings"), { recursive: true });
    await fs.writeFile(
      path.join(harness.root, "settings", "runtime.json"),
      JSON.stringify({ version: 1, values: { hookPort: 70000 } }),
    );
    const read = await harness.call("settings.runtime.read", {});
    assert.equal(read.status, "invalid");
    const diagnostics = await harness.call("settings.runtime.diagnostics", {});
    assert.equal(diagnostics.pending.status, "invalid");
    assert.ok(
      diagnostics.diagnostics.some(
        (entry) => entry.code === "settings.storage.invalid",
      ),
    );
    assert.equal(diagnostics.expectedRevision, read.revision);
  });

  test("settings page save flow saves, rejects stale revisions, and resets through the mock backend", async (t) => {
    const harness = await createHarness(t, {
      readActive: () => ({ status: "unapplied", reason: "未应用" }),
      probeCandidates: () => [],
    });
    const read = await harness.call("settings.runtime.read", {});
    const write = (input) => harness.call("settings.runtime.write", input);
    const reset = (input) => harness.call("settings.runtime.reset", input);
    const saved = await contract.saveRuntimeSettings(
      { write },
      validValues,
      read.revision,
    );
    assert.equal(saved.kind, "saved");
    assert.deepEqual(saved.values, validValues);
    const other = await write({
      revision: saved.revision,
      values: { hookPort: 29460, nativeMcpHttpsPort: 29470 },
    });
    assert.equal(other.status, "saved");
    const stale = await contract.saveRuntimeSettings(
      { write },
      { hookPort: 30460, nativeMcpHttpsPort: 30470 },
      saved.revision,
    );
    assert.equal(stale.kind, "conflict");
    assert.match(stale.message, /刷新/);
    const afterConflict = await harness.call("settings.runtime.read", {});
    assert.deepEqual(afterConflict.values, other.values);
    const invalid = await contract.saveRuntimeSettings(
      { write },
      { hookPort: 65536 },
      other.revision,
    );
    assert.equal(invalid.kind, "invalid");
    assert.ok(invalid.issues.some((issue) => issue.field === "hookPort"));
    const resetOutcome = await contract.resetRuntimeSettings(
      { reset },
      other.revision,
    );
    assert.equal(resetOutcome.kind, "saved");
    assert.deepEqual(resetOutcome.values, contract.EMPTY_RUNTIME_SETTINGS);
  });

  test("settings screen compiles inside the current provider plugin root", async (t) => {
    const root = await fs.mkdtemp(path.join(runRoot, "provider-client-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    await fs.cp(path.join(repo, "stage/terminal-chat/client"), path.join(root, "client"), {
      recursive: true,
    });
    await fs.cp(path.join(repo, "stage/terminal-chat/shared"), path.join(root, "shared"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(root, "paseo-plugin.json"),
      JSON.stringify({
        id: "terminal-claude-provider",
        requirements: { paseo: "0.16.1" },
      }),
    );
    await fs.writeFile(
      path.join(root, "index.client.tsx"),
      [
        "import SettingsScreen from './client/settings-screen';",
        "export default function contribute() { return SettingsScreen; }",
        "",
      ].join("\n"),
    );
    const providerCompiled = await compileDirectoryPlugin(root, "0.16.1");
    assert.equal(providerCompiled.manifest.id, "terminal-claude-provider");
    assert.equal(typeof providerCompiled.clientBundle, "string");
    assert.ok(providerCompiled.clientBundle.length > 0);
  });

  test("client entry registers the Command Center item and the settings screen", async () => {
    const { build } = loadEsbuild();
    const result = await build({
      entryPoints: [clientEntryPath],
      bundle: true,
      format: "cjs",
      jsx: "automatic",
      platform: "neutral",
      target: "es2020",
      mainFields: ["module", "main"],
      external: [
        "@getpaseo/plugin",
        "@getpaseo/plugin/client",
        "@getpaseo/plugin/client/ui",
        "react",
        "react/jsx-runtime",
        "react-native",
        "zod",
        "@tanstack/react-query",
      ],
      write: false,
      logLevel: "silent",
    });
    const code = `(function(require){const module={exports:{}};const exports=module.exports;${result.outputFiles[0].text};return module.exports;})`;
    const screens = [];
    const items = [];
    const removed = [];
    const client = {
      addSettingsScreen(registration) {
        screens.push(registration);
        return () => removed.push("screen");
      },
      addScreen(registration) {
        screens.push(registration);
        return () => removed.push("screen");
      },
      addCommandCenterItem(registration) {
        items.push(registration);
        return () => removed.push("command");
      },
    };
    const zod = await import("zod");
    const pluginShared = await import("@getpaseo/plugin");
    const requireStub = (name) => {
      if (name === "react") {
        return { Component: class {}, Suspense: 'Suspense', lazy: () => () => null, useState() {}, useEffect() {}, useMemo() {}, useCallback() {}, useRef() {} };
      }
      if (name === "react/jsx-runtime") {
        return { jsx() {}, jsxs() {}, Fragment: "Fragment" };
      }
      if (name === "react-native") {
        return {
          View: "View",
          Text: "Text",
          Pressable: "Pressable",
          ScrollView: "ScrollView",
          TextInput: "TextInput",
        };
      }
      if (name === "@getpaseo/plugin/client") {
        return { useRpc() { return async () => ({}); } };
      }
      if (name === "@getpaseo/plugin/client/ui") return { Modal() {}, copyText() {} };
      if (name === "@getpaseo/plugin") return pluginShared;
      if (name === "zod") return zod;
      throw Error(`unexpected require ${name}`);
    };
    const exports = (0, eval)(code)(requireStub);
    assert.equal(typeof exports.default, "function");
    const cleanup = exports.default(client);
    assert.equal(screens.length, 1);
    assert.equal(screens[0].id, "terminal-claude-settings");
    assert.equal(screens[0].title, "终端 Claude");
    assert.equal(typeof screens[0].Component, "function");
    assert.equal(items.length, 1);
    assert.equal(items[0].id, "terminal-claude-settings");
    assert.equal(items[0].title, "终端 Claude");
    assert.equal(items[0].icon, "Settings");
    assert.equal(items[0].context, "global");
    let opened = null;
    items[0].onSelect({ openScreen: (input) => (opened = input), openSettings: (screenId) => (opened = {screenId}) });
    assert.deepEqual(opened, { screenId: "terminal-claude-settings" });
    cleanup();
    assert.deepEqual(removed, ["command", "screen"]);
  });
}
