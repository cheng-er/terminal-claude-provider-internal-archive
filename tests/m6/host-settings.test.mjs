import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from 'node:module';

const sdk = new URL("../../stage/terminal-chat/sdk/node_modules/", import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "zod") return nextResolve(new URL("zod/index.js", sdk).href, context);
    if (specifier === "@getpaseo/plugin") return nextResolve(new URL("../../deploy/test-fixtures/reviewed-host/settings-sdk.mjs", import.meta.url).href, context);
    return nextResolve(specifier, context);
  },
});
const contract = await import("../../stage/terminal-chat/shared/settings-contract.ts");
hooks.deregister();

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
