import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeTrustedRootsLocator } from './write-trusted-roots.mjs';
import { assertNoReparsePoint } from '../stage/terminal-chat/server/trusted-path.mjs';
import { freezeLegacyHistory } from '../stage/terminal-chat/server/legacy-history/indexer.mjs';
import {
  absoluteRoot,
  checkedDirectory,
  digest as hashBytes,
  failure,
  isDigest,
  MAX_INDEX_BYTES,
  parseJson,
  readBounded,
} from '../stage/terminal-chat/server/legacy-history/files.mjs';

const TRUSTED_LOCATOR_STEP = 'write-trusted-locator';
const LEGACY_FREEZE_STEP = 'freeze-legacy-history';
const MAX_MANIFEST_ENTRIES = 2048;

const TRUSTED_OWN_CODES = new Set([
  'TRUSTED_ROOTS_PATH',
  'TRUSTED_ROOTS_LINK',
  'TRUSTED_ROOTS_OS_PATH',
  'TRUSTED_LOCATOR_DRIFT',
  'TRUSTED_LOCATOR_MISMATCH',
  'TRUSTED_LOCATOR_ROLLBACK_MISMATCH',
  'TRUSTED_LOCATOR_INVALID_PLAN',
  'TRUSTED_LOCATOR_INVALID_JOURNAL',
  'TRUSTED_LOCATOR_INVALID_RUNTIME',
]);

export const LEGACY_FREEZE_CONFLICT_CODES = Object.freeze([
  'LEGACY_FREEZE_CONFLICT',
  'LEGACY_FREEZE_MISMATCH',
  'LEGACY_FREEZE_INVALID_PLAN',
  'ARCHIVE_DIGEST_MISMATCH',
  'INVALID_INDEX',
  'FILE_CHANGED',
  'FILE_TYPE',
  'REPARSE_POINT',
  'FILE_TOO_LARGE',
  'INVALID_ROOT',
  'INVALID_SOURCE_DIGEST',
  'OVERLAPPING_ROOTS',
  'INVALID_MANIFEST',
  'SOURCE_DIGEST_MISMATCH',
  'ARCHIVE_TOO_LARGE',
  'INDEX_TOO_LARGE',
]);

export const LEGACY_FREEZE_IO_CODES = Object.freeze([
  'LEGACY_FREEZE_IO_ERROR',
]);

const LEGACY_OWN_CODES = new Set(LEGACY_FREEZE_CONFLICT_CODES);

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function safeIoCode(code) {
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'UNKNOWN';
}

function stepError(code) {
  return Object.assign(new Error(code), { code });
}

function classifyTrustedError(error) {
  if (typeof error?.code === 'string' && TRUSTED_OWN_CODES.has(error.code)) {
    return { ok: false, code: error.code };
  }
  if (typeof error?.message === 'string' && TRUSTED_OWN_CODES.has(error.message)) {
    return { ok: false, code: error.message };
  }
  if (error instanceof SyntaxError) {
    return { ok: false, code: 'TRUSTED_LOCATOR_INVALID_RUNTIME' };
  }
  return { ok: false, code: 'TRUSTED_LOCATOR_IO_ERROR', detail: safeIoCode(error?.code) };
}

function classifyLegacyError(error) {
  if (error?.code === 'ARCHIVE_CONFLICT') {
    return { ok: false, code: 'LEGACY_FREEZE_CONFLICT' };
  }
  if (typeof error?.code === 'string' && LEGACY_OWN_CODES.has(error.code)) {
    return { ok: false, code: error.code };
  }
  if (error?.archiveIntegrity === true) {
    return { ok: false, code: 'LEGACY_FREEZE_CONFLICT' };
  }
  return { ok: false, code: 'LEGACY_FREEZE_IO_ERROR', detail: safeIoCode(error?.code) };
}

function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

async function ordinary(file, { missing = false } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw stepError('TRUSTED_ROOTS_PATH');
  const full = path.resolve(file);
  let attributePath = full;
  for (let current = full; ; current = path.dirname(current)) {
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (!(missing && current === full && error.code === 'ENOENT')) throw error;
      attributePath = path.dirname(full);
    }
    if (stat?.isSymbolicLink() || (current === full && stat && (!stat.isFile() || stat.nlink !== 1))) {
      throw stepError('TRUSTED_ROOTS_LINK');
    }
    if (stat && (await fs.realpath(current)).toLowerCase() !== current.toLowerCase()) {
      throw stepError('TRUSTED_ROOTS_LINK');
    }
    if (current === path.dirname(current)) {
      assertNoReparsePoint(attributePath);
      return full;
    }
  }
}

async function readOptionalOrdinary(filePath, { checked = false } = {}) {
  const resolved = checked ? filePath : await ordinary(filePath, { missing: true });
  try {
    const bytes = await fs.readFile(resolved);
    return { existed: true, bytes, sha256: sha256(bytes) };
  } catch (error) {
    if (error.code === 'ENOENT') return { existed: false, bytes: null, sha256: null };
    throw error;
  }
}

async function writeAtomicBytes(filePath, bytes) {
  const temp = filePath + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx' });
    await ordinary(filePath, { missing: true });
    for (let i = 0; ; i++) {
      try {
        await fs.rename(temp, filePath);
        break;
      } catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || i >= 8) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 5));
      }
    }
  } finally {
    await fs.unlink(temp).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

function isValidPlanFileEntry(entry) {
  return entry !== null &&
    typeof entry === 'object' &&
    typeof entry.path === 'string' &&
    path.isAbsolute(entry.path) &&
    typeof entry.existed === 'boolean' &&
    (entry.existed ? isDigest(entry.beforeSha256) : entry.beforeSha256 === null) &&
    isDigest(entry.afterSha256);
}

function parseRestoreFileEntry(restoreEntry, plannedEntry) {
  if (!restoreEntry || typeof restoreEntry !== 'object') return null;
  if (typeof restoreEntry.existed !== 'boolean' || restoreEntry.existed !== plannedEntry.existed) return null;
  if (!restoreEntry.existed) {
    if (restoreEntry.beforeBase64 !== null) return null;
    return { existed: false, beforeBase64: null, beforeBytes: null };
  }
  if (typeof restoreEntry.beforeBase64 !== 'string') return null;
  const beforeBytes = Buffer.from(restoreEntry.beforeBase64, 'base64');
  if (sha256(beforeBytes) !== plannedEntry.beforeSha256) return null;
  return { existed: true, beforeBase64: restoreEntry.beforeBase64, beforeBytes };
}

function validateTrustedPlan(planResult) {
  if (!planResult || typeof planResult !== 'object') return null;
  const { summary, digest, restore } = planResult;
  if (!summary || typeof summary !== 'object' || summary.step !== TRUSTED_LOCATOR_STEP) return null;
  if (!isDigest(digest) || sha256(canonicalJson(summary)) !== digest) return null;
  const files = summary.files;
  if (!files || typeof files !== 'object') return null;
  if (!isValidPlanFileEntry(files.protectedRoots) || !isValidPlanFileEntry(files.location)) return null;
  if (!restore || typeof restore !== 'object' || !restore.files || typeof restore.files !== 'object') return null;
  const protectedRoots = parseRestoreFileEntry(restore.files.protectedRoots, files.protectedRoots);
  const location = parseRestoreFileEntry(restore.files.location, files.location);
  if (!protectedRoots || !location) return null;
  return { protectedRoots, location };
}

function parseJournalFileEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.existed !== 'boolean' || !isDigest(entry.afterSha256)) return null;
  if (!entry.existed) {
    if (entry.beforeBase64 !== null) return null;
    return { existed: false, beforeBytes: null, beforeSha256: null, afterSha256: entry.afterSha256 };
  }
  if (typeof entry.beforeBase64 !== 'string') return null;
  const beforeBytes = Buffer.from(entry.beforeBase64, 'base64');
  const computed = sha256(beforeBytes);
  if (entry.beforeSha256 !== undefined && entry.beforeSha256 !== computed) return null;
  return { existed: true, beforeBytes, beforeSha256: computed, afterSha256: entry.afterSha256 };
}

function validateLegacyPlan(planResult) {
  if (!planResult || typeof planResult !== 'object') return false;
  const { summary, digest, restore } = planResult;
  if (!summary || typeof summary !== 'object' || summary.step !== LEGACY_FREEZE_STEP) return false;
  if (!isDigest(digest) || sha256(canonicalJson(summary)) !== digest) return false;
  if (!isDigest(summary.sourceDigest) || typeof summary.archiveExists !== 'boolean') return false;
  if (summary.existingIndexDigest !== null && !isDigest(summary.existingIndexDigest)) return false;
  if (!restore || typeof restore !== 'object' || restore.kept !== true) return false;
  return true;
}

export function createTrustedLocatorStep({ pluginRoot, runtimeFile, stateRoot, certificateRoot } = {}) {
  function validatePaths() {
    if (typeof pluginRoot !== 'string' || !path.isAbsolute(pluginRoot) ||
        typeof stateRoot !== 'string' || !path.isAbsolute(stateRoot) ||
        (certificateRoot !== undefined && (typeof certificateRoot !== 'string' || !path.isAbsolute(certificateRoot)))) {
      throw stepError('TRUSTED_ROOTS_PATH');
    }
  }

  async function resolveTargetsAndBytes() {
    validatePaths();
    const runtime = await ordinary(runtimeFile);
    JSON.parse(await fs.readFile(runtime, 'utf8'));
    const locationFile = await ordinary(path.join(pluginRoot, 'server', 'trusted-roots-location.ts'), { missing: true });
    const protectedRootsFile = await ordinary(path.join(path.dirname(runtime), 'terminal-chat-protected-roots.json'), { missing: true });
    const protectedRootsBytes = Buffer.from(
      JSON.stringify({
        kind: 'terminal-chat-protected-roots',
        runtimeFile: runtime,
        pluginRoot,
        stateRoot,
        certificateRoot,
      }) + '\n',
      'utf8',
    );
    const locationBytes = Buffer.from(`export const description = ${JSON.stringify(protectedRootsFile)};\n`, 'utf8');
    return {
      protectedRootsFile,
      locationFile,
      protectedRootsSha256: sha256(protectedRootsBytes),
      locationSha256: sha256(locationBytes),
    };
  }

  return {
    name: TRUSTED_LOCATOR_STEP,

    async plan() {
      try {
        const targets = await resolveTargetsAndBytes();
        const currentProtected = await readOptionalOrdinary(targets.protectedRootsFile, { checked: true });
        const currentLocation = await readOptionalOrdinary(targets.locationFile, { checked: true });
        const summary = {
          step: TRUSTED_LOCATOR_STEP,
          files: {
            protectedRoots: {
              path: targets.protectedRootsFile,
              existed: currentProtected.existed,
              beforeSha256: currentProtected.sha256,
              afterSha256: targets.protectedRootsSha256,
            },
            location: {
              path: targets.locationFile,
              existed: currentLocation.existed,
              beforeSha256: currentLocation.sha256,
              afterSha256: targets.locationSha256,
            },
          },
        };
        const digest = sha256(canonicalJson(summary));
        const restore = {
          files: {
            protectedRoots: {
              existed: currentProtected.existed,
              beforeBase64: currentProtected.existed ? currentProtected.bytes.toString('base64') : null,
            },
            location: {
              existed: currentLocation.existed,
              beforeBase64: currentLocation.existed ? currentLocation.bytes.toString('base64') : null,
            },
          },
        };
        return { ok: true, summary, digest, restore };
      } catch (error) {
        return classifyTrustedError(error);
      }
    },

    async apply(planResult) {
      try {
        const parsedRestore = validateTrustedPlan(planResult);
        if (!parsedRestore) {
          return { ok: false, code: 'TRUSTED_LOCATOR_INVALID_PLAN' };
        }
        const targets = await resolveTargetsAndBytes();
        const planProtected = planResult.summary.files.protectedRoots;
        const planLocation = planResult.summary.files.location;
        if (targets.protectedRootsFile !== planProtected.path ||
            targets.locationFile !== planLocation.path ||
            targets.protectedRootsSha256 !== planProtected.afterSha256 ||
            targets.locationSha256 !== planLocation.afterSha256) {
          return { ok: false, code: 'TRUSTED_LOCATOR_DRIFT' };
        }

        const currentProtected = await readOptionalOrdinary(targets.protectedRootsFile, { checked: true });
        const currentLocation = await readOptionalOrdinary(targets.locationFile, { checked: true });

        const checks = [
          {
            key: 'protectedRoots',
            current: currentProtected,
            planned: planProtected,
            restore: parsedRestore.protectedRoots,
          },
          {
            key: 'location',
            current: currentLocation,
            planned: planLocation,
            restore: parsedRestore.location,
          },
        ];
        const journalFiles = {};
        for (const item of checks) {
          const matchesBefore = item.restore.existed
            ? item.current.existed === true && item.current.bytes.equals(item.restore.beforeBytes)
            : item.current.existed === false;
          const matchesAfter = item.current.existed === true &&
            item.current.sha256 === item.planned.afterSha256;
          if (!matchesBefore && !matchesAfter) {
            return { ok: false, code: 'TRUSTED_LOCATOR_DRIFT' };
          }
          journalFiles[item.key] = {
            existed: item.restore.existed,
            beforeBase64: item.restore.existed ? item.restore.beforeBase64 : null,
            beforeSha256: item.planned.beforeSha256,
            afterSha256: item.planned.afterSha256,
          };
        }

        await writeTrustedRootsLocator(pluginRoot, runtimeFile, { stateRoot, certificateRoot });
        return {
          ok: true,
          journal: {
            step: TRUSTED_LOCATOR_STEP,
            files: journalFiles,
          },
        };
      } catch (error) {
        return classifyTrustedError(error);
      }
    },

    async verify(planResult) {
      try {
        if (!validateTrustedPlan(planResult)) {
          return { ok: false, code: 'TRUSTED_LOCATOR_INVALID_PLAN' };
        }
        const targets = await resolveTargetsAndBytes();
        const planProtected = planResult.summary.files.protectedRoots;
        const planLocation = planResult.summary.files.location;
        if (targets.protectedRootsFile !== planProtected.path ||
            targets.locationFile !== planLocation.path) {
          return { ok: false, code: 'TRUSTED_LOCATOR_MISMATCH' };
        }
        const currentProtected = await readOptionalOrdinary(targets.protectedRootsFile, { checked: true });
        const currentLocation = await readOptionalOrdinary(targets.locationFile, { checked: true });
        if (!currentProtected.existed || currentProtected.sha256 !== planProtected.afterSha256 ||
            !currentLocation.existed || currentLocation.sha256 !== planLocation.afterSha256) {
          return { ok: false, code: 'TRUSTED_LOCATOR_MISMATCH' };
        }
        return { ok: true, code: null };
      } catch (error) {
        return classifyTrustedError(error);
      }
    },

    async rollback(journal) {
      try {
        if (!journal || typeof journal !== 'object' || journal.step !== TRUSTED_LOCATOR_STEP ||
            !journal.files || typeof journal.files !== 'object') {
          return { ok: false, code: 'TRUSTED_LOCATOR_INVALID_JOURNAL' };
        }
        const parsedProtected = parseJournalFileEntry(journal.files.protectedRoots);
        const parsedLocation = parseJournalFileEntry(journal.files.location);
        if (!parsedProtected || !parsedLocation) {
          return { ok: false, code: 'TRUSTED_LOCATOR_INVALID_JOURNAL' };
        }
        if (typeof pluginRoot !== 'string' || !path.isAbsolute(pluginRoot) ||
            typeof runtimeFile !== 'string' || !path.isAbsolute(runtimeFile)) {
          throw stepError('TRUSTED_ROOTS_PATH');
        }
        const runtime = await ordinary(runtimeFile, { missing: true });
        const protectedRootsFile = await ordinary(path.join(path.dirname(runtime), 'terminal-chat-protected-roots.json'), { missing: true });
        const locationFile = await ordinary(path.join(pluginRoot, 'server', 'trusted-roots-location.ts'), { missing: true });

        const items = [
          { filePath: protectedRootsFile, entry: parsedProtected },
          { filePath: locationFile, entry: parsedLocation },
        ];
        const states = [];
        for (const item of items) {
          const current = await readOptionalOrdinary(item.filePath, { checked: true });
          const isWritten = current.existed === true && current.sha256 === item.entry.afterSha256;
          const isOriginal = current.existed === item.entry.existed && current.sha256 === item.entry.beforeSha256;
          if (!isWritten && !isOriginal) {
            return { ok: false, code: 'TRUSTED_LOCATOR_DRIFT' };
          }
          states.push({ ...item, isOriginal });
        }

        for (const state of states) {
          if (state.isOriginal) continue;
          if (state.entry.existed) {
            await writeAtomicBytes(state.filePath, state.entry.beforeBytes);
          } else {
            await fs.unlink(state.filePath).catch(error => {
              if (error.code !== 'ENOENT') throw error;
            });
          }
        }

        for (const state of states) {
          const after = await readOptionalOrdinary(state.filePath);
          if (state.entry.existed) {
            if (!after.existed || !after.bytes.equals(state.entry.beforeBytes)) {
              return { ok: false, code: 'TRUSTED_LOCATOR_ROLLBACK_MISMATCH' };
            }
          } else if (after.existed) {
            return { ok: false, code: 'TRUSTED_LOCATOR_ROLLBACK_MISMATCH' };
          }
        }
        return { ok: true, code: null };
      } catch (error) {
        return classifyTrustedError(error);
      }
    },
  };
}

export function createLegacyFreezeStep({ sourceRoot, archiveParent, sourceDigest } = {}) {
  return {
    name: LEGACY_FREEZE_STEP,

    async plan() {
      try {
        const source = absoluteRoot(sourceRoot);
        const parent = absoluteRoot(archiveParent);
        const archiveRoot = path.join(parent, 'legacy-history');
        if (sourceDigest !== undefined && !isDigest(sourceDigest)) {
          throw failure('INVALID_SOURCE_DIGEST');
        }
        if (inside(source, archiveRoot) || inside(archiveRoot, source)) {
          throw failure('OVERLAPPING_ROOTS');
        }
        await checkedDirectory(parent);
        const manifestBytes = await readBounded(source, 'manifest.json', MAX_INDEX_BYTES);
        const actualSourceDigest = hashBytes(manifestBytes);
        if (sourceDigest !== undefined && actualSourceDigest !== sourceDigest) {
          throw failure('SOURCE_DIGEST_MISMATCH');
        }
        const manifest = parseJson(manifestBytes, 'INVALID_MANIFEST');
        if (manifest?.v !== 1 || !Array.isArray(manifest.entries) || manifest.entries.length > MAX_MANIFEST_ENTRIES) {
          throw failure('INVALID_MANIFEST');
        }

        let archiveExists = false;
        let existingIndexDigest = null;
        try {
          await checkedDirectory(archiveRoot);
          archiveExists = true;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (archiveExists) {
          const indexBytes = await readBounded(archiveRoot, 'index.json', MAX_INDEX_BYTES);
          parseJson(indexBytes, 'INVALID_INDEX');
          existingIndexDigest = hashBytes(indexBytes);
        }

        const summary = {
          step: LEGACY_FREEZE_STEP,
          sourceDigest: actualSourceDigest,
          archiveExists,
          existingIndexDigest,
        };
        const digest = sha256(canonicalJson(summary));
        const restore = { kept: true };
        return { ok: true, summary, digest, restore };
      } catch (error) {
        return classifyLegacyError(error);
      }
    },

    async apply(planResult) {
      try {
        if (!validateLegacyPlan(planResult)) {
          return { ok: false, code: 'LEGACY_FREEZE_INVALID_PLAN' };
        }
        const effectiveDigest = sourceDigest !== undefined ? sourceDigest : planResult.summary.sourceDigest;
        if (!isDigest(effectiveDigest)) {
          return { ok: false, code: 'INVALID_SOURCE_DIGEST' };
        }
        if (effectiveDigest !== planResult.summary.sourceDigest) {
          return { ok: false, code: 'SOURCE_DIGEST_MISMATCH' };
        }
        const result = await freezeLegacyHistory({
          sourceRoot,
          archiveParent,
          sourceDigest: effectiveDigest,
        });
        return {
          ok: true,
          journal: {
            step: LEGACY_FREEZE_STEP,
            sourceDigest: result.sourceDigest,
            indexDigest: result.indexDigest,
          },
        };
      } catch (error) {
        return classifyLegacyError(error);
      }
    },

    async verify(planResult, journal) {
      try {
        if (!validateLegacyPlan(planResult)) {
          return { ok: false, code: 'LEGACY_FREEZE_INVALID_PLAN' };
        }
        const effectiveDigest = sourceDigest !== undefined ? sourceDigest : planResult.summary.sourceDigest;
        if (!isDigest(effectiveDigest)) {
          return { ok: false, code: 'INVALID_SOURCE_DIGEST' };
        }
        if (effectiveDigest !== planResult.summary.sourceDigest) {
          return { ok: false, code: 'SOURCE_DIGEST_MISMATCH' };
        }
        const parent = absoluteRoot(archiveParent);
        const archiveRoot = path.join(parent, 'legacy-history');
        try {
          await checkedDirectory(archiveRoot);
        } catch (error) {
          if (error.code === 'ENOENT') {
            return { ok: false, code: 'LEGACY_FREEZE_MISMATCH' };
          }
          throw error;
        }
        const existingIndexBytes = await readBounded(archiveRoot, 'index.json', MAX_INDEX_BYTES);
        const existingIndexDigest = hashBytes(existingIndexBytes);
        const result = await freezeLegacyHistory({
          sourceRoot,
          archiveParent,
          sourceDigest: effectiveDigest,
        });
        if (result.sourceDigest !== planResult.summary.sourceDigest || result.indexDigest !== existingIndexDigest) {
          return { ok: false, code: 'LEGACY_FREEZE_MISMATCH' };
        }
        const expectedIndexDigest = journal?.indexDigest ?? planResult.summary.existingIndexDigest ?? null;
        if (expectedIndexDigest !== null && result.indexDigest !== expectedIndexDigest) {
          return { ok: false, code: 'LEGACY_FREEZE_MISMATCH' };
        }
        return { ok: true, code: null };
      } catch (error) {
        return classifyLegacyError(error);
      }
    },

    async rollback() {
      return { ok: true, code: 'LEGACY_FREEZE_KEPT' };
    },
  };
}
