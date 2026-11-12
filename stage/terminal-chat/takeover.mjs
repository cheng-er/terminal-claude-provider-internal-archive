import path from 'node:path';
/**
 * Pure orchestration: no terminal, network, filesystem, or process access.
 * See CONTRACT.md for the mandatory adapter fencing and receipt contract.
 */
export const STATES = Object.freeze([
  'requested', 'frozen', 'stopping', 'stopped', 'launching', 'registered', 'switched', 'done', 'failed',
]);
export const FAILURE_NOTICE = '接管失败，消息没有送出，可以再输入 /take-over 重试';
export const RESTART_NOTICE = '接管中断，无法确认终端状态。请输入 /restart-terminal 恢复对话（会保留上下文）。';
export const RESTORED_NOTICE = '接管没有完成，已恢复原对话，可以再输入 /take-over 重试';
export const VISIBLE_EXIT_NOTICE = '终端里的 Claude 已退出';
export class StaleEpochError extends Error {
  constructor() { super('Takeover epoch/revision superseded'); this.name = 'StaleEpochError'; }
}
export class TakeoverError extends Error {
  constructor(message) { super(message); this.name = 'TakeoverError'; }
}

const copy = value => structuredClone(value);
const isAbsolute = s => typeof s === 'string' && /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(s);
const nonempty = s => typeof s === 'string' && s.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s);
const sameRun = (a, b) => a?.terminalId === b?.terminalId && a?.runId === b?.runId;
const cwdKey = s => /^[a-z]:[\\/]|^\\\\/i.test(s ?? '') ? path.win32.normalize(s).replace(/[\\/]+$/, '').toLowerCase() : path.posix.normalize(s ?? '');
const sameCwd = (a, b) => typeof a === 'string' && typeof b === 'string' && cwdKey(a) === cwdKey(b);
// Old hooks overwrote cwd after cd. For those rows only, the fenced managed /
// takeover source supplies launch cwd; callers still verify every other identity.
export const sameRegistrationCwd = (reg, launchCwd) => isAbsolute(reg?.cwd) && nonempty(reg?.cwd) &&
  (!Object.hasOwn(reg, 'hookCwd') || sameCwd(reg.cwd, launchCwd));
const rolledBack = row => row?.recovery?.hiddenRestartCompleted || row?.recovery?.inPlaceRestored;
export const visibleSource = row => row.currentVisible ?? { ...row.source, ...row.target, terminalWorkspaceId: row.source.workspaceId, terminalVisible: true, ownerSuppressed: true };
const recoverySession = row => row.recovery?.fromSource?.sessionId ?? row.currentVisible?.sessionId ?? row.source.sessionId;
const limits = { stopTimeoutMs: 10000, registerTimeoutMs: 30000, cardTimeoutMs: 10000, pollMs: 100 };

/** Owner must consult this durable gate BEFORE attempting any automatic start. */
export const allowsHiddenStart = (row, { explicitRestart = false } = {}) => !row || !!rolledBack(row) ||
  (row.recovery?.hiddenRestartReady === true && explicitRestart === true);
export const blocksHiddenOwner = row => !allowsHiddenStart(row);
/** Admission and existing delivery workers must consult this gate under their write lease. */
export const blocksDelivery = row => !!row && !rolledBack(row) && (row.state !== 'done' || row.visibleExited === true || row.pendingVisibleExit === true);

export function validateTerminalInput(input) {
  if (!input || !['text', 'enter', 'escape'].includes(input.kind)) throw new TakeoverError('Unsupported terminal input');
  const keys = Object.keys(input).sort().join(',');
  if (input.kind === 'text') {
    if (keys !== 'kind,text' || !nonempty(input.text)) throw new TakeoverError('Invalid terminal text');
  } else if (keys !== 'kind') throw new TakeoverError('Key input cannot carry data');
  return copy(input);
}

function validateSource(input) {
  for (const k of ['acpSessionId', 'agentId', 'sessionId', 'terminalId', 'runId', 'workspaceId', 'terminalWorkspaceId']) {
    if (!nonempty(input?.[k])) throw new TakeoverError(`Missing or invalid ${k}`);
  }
  if (!isAbsolute(input.cwd) || !nonempty(input.cwd) || !isAbsolute(input.program) || !nonempty(input.program)) {
    throw new TakeoverError('Absolute cwd and program required');
  }
  if (input.terminalVisible === true) throw new TakeoverError('Terminal already visible');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.sessionId)) {
    throw new TakeoverError('Invalid Claude session UUID');
  }
  if (!Array.isArray(input.effectiveArgs) || input.effectiveArgs.some(a => typeof a !== 'string' || /[\x00\r\n]/.test(a) ||
      /^(?:--resume|--continue|--session-id|--fork-session|-r|-c)(?:=|$)/.test(a) || a === '--')) {
    throw new TakeoverError('effectiveArgs must exclude resume/continue/session-id selectors');
  }
  if (!input.effectiveOptions || typeof input.effectiveOptions !== 'object' || Array.isArray(input.effectiveOptions)) {
    throw new TakeoverError('Current effectiveOptions required');
  }
  return copy(input);
}

function settings(options = {}) {
  const cfg = { ...limits, cardPolicy: 'invalidate', ...options };
  if (!['invalidate', 'wait'].includes(cfg.cardPolicy)) throw new TakeoverError('Unknown card policy');
  for (const name of Object.keys(limits)) {
    if (!Number.isSafeInteger(cfg[name]) || cfg[name] <= 0) throw new TakeoverError(`Invalid ${name}`);
  }
  return cfg;
}

export class Takeover {
  constructor(deps) {
    this.d = deps;
    for (const [group, names] of Object.entries({
      store: ['read', 'compareAndSwap'], clock: ['now', 'sleep'], queue: ['pause', 'release'],
      cards: ['read', 'invalidate', 'reopenRun'], terminal: ['inspect', 'write', 'close', 'launch', 'closeRun'],
      registration: ['read'], bindings: ['read', 'switch'], owner: ['setSuppressed'],
      receipts: ['read'],
    })) for (const name of names) {
      if (typeof deps?.[group]?.[name] !== 'function') throw new TakeoverError(`Missing adapter ${group}.${name}`);
    }
    if (typeof deps.id !== 'function') throw new TakeoverError('Missing id factory');
  }

  async read(key) { return this.d.store.read(key); }

  /** First caller owns execution; concurrent callers receive the durable in-progress record. */
  async takeOver(input, options) {
    const source = validateSource(input), cfg = settings(options), key = source.acpSessionId;
    for (;;) {
      const old = await this.read(key);
      if (old) {
        if (old.source.agentId !== source.agentId) throw new TakeoverError('ACP ownership conflict');
        if (old.state === 'done') return old.pendingVisibleExit ? this.observeVisibleExit(key, old.epoch) : old;
        if (rolledBack(old)) {
          if (source.sessionId !== (old.recovery.restoredSource?.sessionId ?? recoverySession(old)) || source.workspaceId !== old.source.workspaceId || !sameCwd(source.cwd, old.source.cwd)) {
            throw new TakeoverError('Restored hidden source identity changed');
          }
          await this.#checkHiddenSource(old, source);
          const next = { v: 1, key, epoch: old.epoch + 1, revision: old.revision + 1,
            state: 'requested', source, cfg, operation: this.d.id(), effects: {},
            previousOperation: old.operation, createdAt: this.d.clock.now(), updatedAt: this.d.clock.now() };
          if (!nonempty(next.operation) || next.operation === old.operation) throw new TakeoverError('New operation id required');
          if (await this.d.store.compareAndSwap(key, old, next)) return this.#drive(next);
          continue;
        }
        if (!sameRun(old.source, source) || old.source.sessionId !== source.sessionId) throw new TakeoverError('Source identity changed');
        if (old.state !== 'failed') return old;
        try { return await this.recover(key, old.epoch); }
        catch (error) { if (error instanceof StaleEpochError) return this.#required(key); throw error; }
      }
      const row = { v: 1, key, epoch: 1, revision: 1, state: 'requested', source, cfg,
        operation: this.d.id(), effects: {}, createdAt: this.d.clock.now(), updatedAt: this.d.clock.now() };
      if (!nonempty(row.operation)) throw new TakeoverError('Invalid operation id');
      if (await this.d.store.compareAndSwap(key, null, row)) return this.#drive(row);
    }
  }

  /** Explicit restart/recovery takes a NEW epoch. Never auto-steal based on elapsed time. */
  async recover(key, expectedEpoch) {
    const old = await this.#required(key);
    if (expectedEpoch !== undefined && old.epoch !== expectedEpoch) throw new StaleEpochError();
    if (old.state === 'done') return old.pendingVisibleExit ? this.observeVisibleExit(key, old.epoch) : old;
    if (old.recovery?.mode === 'restoring-in-place') {
      const row = { ...old, epoch: old.epoch + 1, revision: old.revision + 1 };
      if (!await this.d.store.compareAndSwap(key, old, row)) throw new StaleEpochError();
      await this.#finishInPlace(row);
      return copy(row);
    }
    if (old.recovery) throw new TakeoverError('Hidden restart handoff in progress; complete that recovery first');
    const row = { ...old, epoch: old.epoch + 1, revision: old.revision + 1,
      state: old.state === 'failed' ? old.resumeState : old.state,
      failure: null, recovery: null, deadlines: {}, updatedAt: this.d.clock.now() };
    if (old.failure?.retryWrites) row.writeAttempt = (old.writeAttempt ?? 1) + 1;
    if (!STATES.includes(row.state) || row.state === 'failed') throw new TakeoverError('Invalid recovery checkpoint');
    if (!await this.d.store.compareAndSwap(key, old, row)) throw new StaleEpochError();
    return this.#drive(row);
  }

  /**
   * Failed, uncommitted takeover -> explicit /restart-terminal handoff.
   * Close any uncertain visible run BEFORE unsuppressing owner. Queue stays frozen.
   * Caller must finish hidden restart + verified binding before releasing/cancelling its queue.
   */
  async prepareHiddenRestart(key, expectedEpoch) {
    const old = await this.#required(key);
    if (old.epoch !== expectedEpoch) throw new StaleEpochError();
    if (rolledBack(old)) throw new TakeoverError('Recovery already completed');
    if ((!old.visibleExited && (old.state !== 'failed' || old.resumeState === 'switched')) ||
        (old.visibleExited && old.state !== 'done' && old.state !== 'failed')) throw new TakeoverError('Cannot rollback a committed takeover');
    if (old.recovery?.hiddenRestartReady) return old;
    const fromSource = old.visibleExited ? visibleSource(old) : old.source;
    const row = { ...old, state: 'failed', epoch: old.epoch + 1, revision: old.revision + 1,
      recovery: { mode: 'preparing-hidden-restart', fromSource }, updatedAt: this.d.clock.now() };
    if (!await this.d.store.compareAndSwap(key, old, row)) throw new StaleEpochError();
    const binding = await this.d.bindings.read(this.#context(row));
    if (!sameRun(binding, fromSource) || binding.agentId !== row.source.agentId) {
      await this.#save(row, { recovery: null });
      throw new TakeoverError('Binding already changed; reconcile takeover instead of hidden restart');
    }
    await this.#effect(row, 'restart-pause', ctx => this.d.queue.pause(ctx, { source: fromSource }));
    if (row.launch) await this.#effect(row, 'restart-close-visible', ctx => this.d.terminal.closeRun(ctx, {
      runId: row.launch.runId, operation: row.operation, workspaceId: row.source.workspaceId,
    }));
    // The committed durable handoff is the owner gate. The adapter must require
    // restartOnly and the same fencing epoch, rather than immediate auto-spawn.
    await this.#effect(row, 'restart-unsuppress', ctx => this.d.owner.setSuppressed(ctx, {
      suppressed: false, restartOnly: true, source: row.source,
    }));
    await this.#save(row, { recovery: { fromSource, hiddenRestartReady: true, queueStillFrozen: true,
      command: '/restart-terminal', sessionId: fromSource.sessionId } });
    return copy(row);
  }

  /** Verify caller's explicit hidden restart, cancel its stale queued turns, reopen admission. */
  async completeHiddenRestart(key, expectedEpoch, input) {
    const restored = validateSource(input), old = await this.#required(key);
    if (old.epoch !== expectedEpoch) throw new StaleEpochError();
    if (!old.recovery?.hiddenRestartReady) throw new TakeoverError('Hidden restart not prepared');
    if (old.recovery.hiddenRestartCompleted) return old;
    if (restored.acpSessionId !== key || restored.agentId !== old.source.agentId ||
        restored.sessionId !== recoverySession(old) || !sameCwd(restored.cwd, old.source.cwd) ||
        restored.workspaceId !== old.source.workspaceId || restored.runId === old.source.runId || restored.runId === old.recovery.fromSource?.runId) {
      throw new TakeoverError('Hidden recovery identity mismatch');
    }
    if (old.recovery.restoringSource && !sameRun(old.recovery.restoringSource, restored)) {
      throw new TakeoverError('Hidden recovery target changed during completion');
    }
    const row = { ...old, epoch: old.epoch + 1, revision: old.revision + 1,
      recovery: { ...old.recovery, restoringSource: restored }, updatedAt: this.d.clock.now() };
    if (!await this.d.store.compareAndSwap(key, old, row)) throw new StaleEpochError();
    const binding = await this.d.bindings.read(this.#context(row));
    if (!sameRun(binding, restored) || binding.agentId !== restored.agentId ||
        binding.sessionId !== restored.sessionId || binding.terminalVisible === true ||
        binding.terminalWorkspaceId !== restored.terminalWorkspaceId) throw new TakeoverError('Hidden recovery binding mismatch');
    const reg = await this.d.registration.read(this.#context(row), { target: restored });
    if (!reg || reg.v !== 1 || !sameRun(reg, restored) || reg.sessionId !== restored.sessionId ||
        reg.workspaceId !== restored.terminalWorkspaceId || !sameRegistrationCwd(reg, restored.cwd) || reg.terminalVisible === true ||
        reg.managedAgentId !== restored.agentId || reg.managedSessionId !== key || !nonempty(reg.startId) || reg.ended) {
      throw new TakeoverError('Hidden recovery registration mismatch');
    }
    await this.#effect(row, 'restart-release', ctx => this.d.queue.release(ctx, {
      source: row.recovery.fromSource ?? row.source, originalSource: row.source, target: restored, mode: 'hidden-restart', cancelQueued: true,
      preserveMessageIds: true, preserveRecordMap: true, resendWritten: false,
    }));
    await this.#save(row, { failure: null, notice: null, recovery: { ...row.recovery, hiddenRestartCompleted: true, restoredSource: restored,
      queueStillFrozen: false } });
    return copy(row);
  }

  /** Coordinator calls this after the visible run ends; only explicit restart may return to hidden mode. */
  async observeVisibleExit(key, expectedEpoch) {
    const row = await this.#required(key);
    if (row.epoch !== expectedEpoch) throw new StaleEpochError();
    if (!['done', 'registered', 'switched'].includes(row.state) &&
        !(row.state === 'failed' && ['registered', 'switched'].includes(row.resumeState))) throw new TakeoverError('Visible takeover not committed');
    const visible = visibleSource(row);
    const binding = await this.d.bindings.read(this.#context(row));
    const frame = await this.d.terminal.inspect(this.#context(row), { source: visible });
    if (!sameRun(binding, visible) || binding.agentId !== row.source.agentId || binding.sessionId !== visible.sessionId ||
        binding.terminalVisible !== true || binding.ownerSuppressed !== true || !sameRun(frame, visible) ||
        frame.sessionId !== visible.sessionId || frame.processExited !== true) {
      throw new TakeoverError('Visible exit receipt identity mismatch');
    }
    // Persist completion first, keeping delivery blocked across the notification checkpoint.
    if (row.state !== 'done') await this.#save(row, { state: 'done', terminalVisible: true, pendingVisibleExit: true, failure: null });
    await this.#save(row, { visibleExited: true, pendingVisibleExit: false, notice: VISIBLE_EXIT_NOTICE });
    return copy(row);
  }

  async #checkHiddenSource(row, source) {
    const binding = await this.d.bindings.read(this.#context(row));
    const reg = await this.d.registration.read(this.#context(row), { target: source });
    if (!sameRun(binding, source) || binding.agentId !== source.agentId || binding.sessionId !== source.sessionId || binding.terminalVisible === true ||
        !reg || reg.v !== 1 || !sameRun(reg, source) || reg.sessionId !== source.sessionId || reg.ended || reg.terminalVisible === true ||
        reg.workspaceId !== source.terminalWorkspaceId || !sameRegistrationCwd(reg, source.cwd) || !nonempty(reg.startId) ||
        reg.managedAgentId !== source.agentId || reg.managedSessionId !== source.acpSessionId) throw new TakeoverError('Current hidden binding/registration mismatch');
  }

  async #required(key) {
    const row = await this.read(key);
    if (!row) throw new TakeoverError('No takeover record');
    if (row.v !== 1 || !STATES.includes(row.state)) throw new TakeoverError('Invalid takeover record');
    return row;
  }

  async #guard(row) {
    const current = await this.#required(row.key);
    if (current.epoch !== row.epoch) throw new StaleEpochError();
    return current;
  }

  #context(row, operationId) {
    return Object.freeze({ key: row.key, epoch: row.epoch, operationId,
      assertCurrent: () => this.#guard(row) });
  }

  async #save(row, patch) {
    const next = { ...row, ...copy(patch), revision: row.revision + 1, updatedAt: this.d.clock.now() };
    if (!await this.d.store.compareAndSwap(row.key, row, next)) throw new StaleEpochError();
    Object.assign(row, next);
  }

  async #effect(row, name, execute) {
    await this.#guard(row);
    let effect = row.effects[name];
    if (effect?.status === 'done') return copy(effect.value);
    if (effect?.status === 'pending') {
      const receipt = await this.d.receipts.read(this.#context(row, effect.operationId));
      if (receipt?.status === 'applied') {
        const value = receipt.value ?? null;
        await this.#save(row, { effects: { ...row.effects, [name]: { ...effect, status: 'done', value } } });
        return copy(value);
      }
      if (receipt?.status !== 'absent') throw new TakeoverError('Effect receipt uncertain; explicit reconciliation required');
    }
    if (!effect) {
      effect = { status: 'pending', operationId: `${row.operation}:${name}` };
      await this.#save(row, { effects: { ...row.effects, [name]: effect } });
    }
    const value = (await execute(this.#context(row, effect.operationId))) ?? null;
    await this.#guard(row);
    await this.#save(row, { effects: { ...row.effects, [name]: { ...effect, status: 'done', value } } });
    return copy(value);
  }

  async #deadline(row, name, duration) {
    if (row.deadlines?.[name] === undefined) await this.#save(row, {
      deadlines: { ...row.deadlines, [name]: this.d.clock.now() + duration },
    });
    return row.deadlines[name];
  }

  async #pause(row, deadline, message) {
    await this.#guard(row);
    const remaining = deadline - this.d.clock.now();
    if (remaining <= 0) throw new TakeoverError(message);
    await this.d.clock.sleep(Math.min(row.cfg.pollMs, remaining));
  }

  async #freeze(row) {
    await this.#effect(row, 'pause', ctx => this.d.queue.pause(ctx, { source: row.source }));
    await this.#effect(row, 'suppress', ctx => this.d.owner.setSuppressed(ctx, { suppressed: true, source: row.source }));
    const binding = await this.d.bindings.read(this.#context(row));
    if (!sameRun(binding, row.source) || binding.agentId !== row.source.agentId || binding.sessionId !== row.source.sessionId) {
      throw new TakeoverError('Source binding changed before takeover');
    }
    const deadline = await this.#deadline(row, 'cards', row.cfg.cardTimeoutMs);
    for (;;) {
      await this.#guard(row);
      const pending = await this.d.cards.read(this.#context(row), { source: row.source });
      if (!Array.isArray(pending)) throw new TakeoverError('Invalid pending card response');
      if (!pending.length) break;
      if (row.cfg.cardPolicy === 'invalidate') {
        await this.#effect(row, 'invalidate', ctx => this.d.cards.invalidate(ctx, {
          source: row.source, reason: 'take-over', invalidateRun: true,
        }));
      }
      await this.#pause(row, deadline, 'Pending interaction settlement timed out');
    }
    await this.#save(row, { state: 'frozen' });
  }

  async #write(row, name, input) {
    const validated = validateTerminalInput(input);
    return this.#effect(row, `${row.writeAttempt ?? 1}:${name}`, ctx => this.d.terminal.write(ctx, {
      terminalId: row.source.terminalId, runId: row.source.runId,
      sessionId: row.source.sessionId, input: validated,
    }));
  }

  async #stop(row) {
    const deadline = await this.#deadline(row, 'stop', row.cfg.stopTimeoutMs);
    for (;;) {
      await this.#guard(row);
      const frame = await this.d.terminal.inspect(this.#context(row), { source: row.source });
      if (!sameRun(frame, row.source) || frame.sessionId !== row.source.sessionId) {
        throw new TakeoverError('Hidden terminal receipt identity mismatch');
      }
      if (frame.ended === true || frame.processExited === true || frame.present === false) break;
      if (this.d.clock.now() >= deadline) throw Object.assign(new TakeoverError('SessionEnd/process-exit timed out'), { retryWrites: true });
      if (frame.busy === true && frame.menu !== true) {
        await this.#write(row, 'escape', { kind: 'escape' });
      } else if (frame.ready === true && frame.promptEmpty === true && frame.menu !== true) {
        await this.#write(row, 'exit-text', { kind: 'text', text: '/exit' });
        await this.#write(row, 'exit-enter', { kind: 'enter' });
      } else if (!frame.busy && frame.menu !== true && frame.promptEmpty === false && frame.promptText === '/exit' &&
          Object.entries(row.effects).some(([name, effect]) => name.endsWith(':exit-text') && effect.status === 'done')) {
        // Finish only our proven /exit draft; never append a second command.
        await this.#write(row, 'exit-enter', { kind: 'enter' });
      }
      try { await this.#pause(row, deadline, 'SessionEnd/process-exit timed out'); }
      catch (error) { if (this.d.clock.now() >= deadline) error.retryWrites = true; throw error; }
    }
    await this.#effect(row, 'close', ctx => this.d.terminal.close(ctx, { source: row.source }));
    await this.#save(row, { state: 'stopped' });
  }

  #validateTarget(row, target) {
    if (!nonempty(target?.terminalId) || target.terminalId === row.source.terminalId ||
        target.runId !== row.launch.runId || target.workspaceId !== row.source.workspaceId ||
        !sameCwd(target.cwd, row.source.cwd) || target.visible !== true) throw new TakeoverError('Visible launch identity mismatch');
  }

  #validateRegistration(row, reg, { allowEnded = false } = {}) {
    if (!reg || reg.v !== 1 || !sameRun(reg, row.target) || reg.sessionId !== row.source.sessionId ||
        reg.workspaceId !== row.source.workspaceId || !sameRegistrationCwd(reg, row.source.cwd) || !nonempty(reg.startId) || reg.terminalVisible !== true ||
        reg.managedAgentId !== row.source.agentId || reg.managedSessionId !== row.source.acpSessionId || (reg.ended && !allowEnded)) {
      throw new TakeoverError('SessionStart registration identity mismatch');
    }
  }

  async #launch(row) {
    const existingEffect = row.effects.launch;
    const prepare = async () => {if (this.d.terminal.prepareLaunch) {
      const launch = await this.d.terminal.prepareLaunch(this.#context(row), copy(row.launch));
      if (JSON.stringify(launch) !== JSON.stringify(row.launch)) await this.#save(row, { launch });
    }};
    if (!existingEffect) await prepare();
    const target = await this.#effect(row, 'launch', async ctx => {
      // The callback runs only for a new effect or a durable proof of absence.
      // Applied effects replay without asking an old startup permit to be fresh.
      if (existingEffect) await prepare();
      return this.d.terminal.launch(ctx, copy(row.launch));
    });
    this.#validateTarget(row, target);
    if (!row.target) await this.#save(row, { target });
    const deadline = await this.#deadline(row, 'registration', row.cfg.registerTimeoutMs);
    for (;;) {
      await this.#guard(row);
      const reg = await this.d.registration.read(this.#context(row), { target: row.target });
      if (reg) {
        this.#validateRegistration(row, reg);
        await this.#save(row, { state: 'registered', registration: reg });
        return;
      }
      await this.#pause(row, deadline, 'SessionStart registration timed out');
    }
  }

  async #switch(row) {
    // Even a recovered "registered" checkpoint must still describe the live run.
    const reg = await this.d.registration.read(this.#context(row), { target: row.target });
    if (reg?.ended) {
      this.#validateRegistration(row, reg, { allowEnded: true });
      if (reg.startId !== row.registration.startId) throw new TakeoverError('SessionStart changed after registration');
      await this.observeVisibleExit(row.key, row.epoch);
      Object.assign(row, await this.#required(row.key));
      return;
    }
    this.#validateRegistration(row, reg);
    if (reg.startId !== row.registration.startId) throw new TakeoverError('SessionStart changed after registration');
    await this.#effect(row, 'switch', ctx => this.d.bindings.switch(ctx, {
      expected: row.source, registration: reg,
      next: { ...row.source, terminalId: row.target.terminalId, runId: row.target.runId,
        terminalWorkspaceId: row.source.workspaceId, lastStartId: reg.startId,
        terminalVisible: true, ownerSuppressed: true, takeoverEpoch: row.epoch },
    }));
    await this.#save(row, { state: 'switched' });
  }

  async #release(row) {
    const binding = await this.d.bindings.read(this.#context(row));
    if (!sameRun(binding, row.target) || binding.agentId !== row.source.agentId ||
        binding.sessionId !== row.source.sessionId || binding.terminalVisible !== true || binding.ownerSuppressed !== true) {
      throw new TakeoverError('Committed visible binding changed before queue release');
    }
    const reg = await this.d.registration.read(this.#context(row), { target: row.target });
    this.#validateRegistration(row, reg, { allowEnded: true });
    if (reg.startId !== row.registration.startId) throw new TakeoverError('SessionStart changed before queue release');
    if (reg.ended) {
      await this.observeVisibleExit(row.key, row.epoch);
      Object.assign(row, await this.#required(row.key));
      return;
    }
    await this.#effect(row, 'release', ctx => this.d.queue.release(ctx, {
      source: row.source, target: row.target, sessionId: row.source.sessionId,
      preserveMessageIds: true, preserveRecordMap: true, resendWritten: false,
    }));
    await this.#save(row, { state: 'done', terminalVisible: true });
  }

  async #drive(row) {
    try {
      while (row.state !== 'done') {
        await this.#guard(row);
        switch (row.state) {
          case 'requested': await this.#freeze(row); break;
          case 'frozen': await this.#save(row, { state: 'stopping' }); break;
          case 'stopping': await this.#stop(row); break;
          case 'stopped': {
            const runId = this.d.id();
            if (!nonempty(runId) || runId === row.source.runId) throw new TakeoverError('Invalid new run id');
            await this.#save(row, { state: 'launching', launch: {
              runId, cwd: row.source.cwd, workspaceId: row.source.workspaceId, visible: true,
              program: row.source.program, args: [...row.source.effectiveArgs, '--resume', row.source.sessionId],
              effectiveOptions: row.source.effectiveOptions, agentId: row.source.agentId,
              acpSessionId: row.source.acpSessionId, terminalVisible: true,
              env: { TERMINAL_CHAT_TERMINAL_VISIBLE: '1' },
            } });
            break;
          }
          case 'launching': await this.#launch(row); break;
          case 'registered': await this.#switch(row); break;
          case 'switched': await this.#release(row); break;
          default: throw new TakeoverError('Invalid active takeover state');
        }
      }
      return copy(row);
    } catch (error) {
      if (error instanceof StaleEpochError) throw error;
      if ((await this.#required(row.key)).state === 'done') throw error;
      const resumeState = row.state;
      await this.#save(row, { state: 'failed', resumeState, failure: { id: this.d.id(),
        notice: Object.keys(row.effects).some(name => name.endsWith(':exit-text') || name === 'close') ? RESTART_NOTICE : FAILURE_NOTICE, detail: String(error.message ?? error),
        retryWrites: error.retryWrites === true,
        mayRestartHidden: resumeState !== 'switched', requiresBindingRecheck: true,
        // Unpause may have succeeded before its receipt persisted. Never claim
        // "no messages sent" after commit; only pre-commit failures use that text.
        ...(resumeState === 'switched' ? { notice: '接管终端已切换，队列恢复未完成，请恢复接管操作' } : {}),
      } });
      await this.#restoreInPlace(row);
      return copy(row);
    }
  }

  async #restoreInPlace(row) {
    // A pending /exit write may already have been delivered. Never unfreeze that case.
    if (Object.keys(row.effects).some(name => name.endsWith(':exit-text') || name === 'close')) return;
    if (!['requested', 'frozen', 'stopping'].includes(row.resumeState)) return;
    const frame = await this.d.terminal.inspect(this.#context(row), { source: row.source });
    const binding = await this.d.bindings.read(this.#context(row));
    if (!sameRun(frame, row.source) || frame.sessionId !== row.source.sessionId || !frame.present || frame.ended || frame.processExited ||
        !sameRun(binding, row.source) || binding.agentId !== row.source.agentId || binding.sessionId !== row.source.sessionId) return;
    await this.#save(row, { epoch: row.epoch + 1, recovery: { mode: 'restoring-in-place' } });
    await this.#finishInPlace(row);
  }

  async #finishInPlace(row) {
    const frame = await this.d.terminal.inspect(this.#context(row), { source: row.source });
    const binding = await this.d.bindings.read(this.#context(row));
    if (!sameRun(frame, row.source) || frame.sessionId !== row.source.sessionId || !frame.present || frame.ended || frame.processExited ||
        !sameRun(binding, row.source) || binding.agentId !== row.source.agentId || binding.sessionId !== row.source.sessionId) {
      throw new TakeoverError('Original hidden run changed during in-place restoration');
    }
    await this.#effect(row, 'restore-cards', ctx => this.d.cards.reopenRun(ctx, { source: row.source, keepRequestTombstones: true }));
    await this.#effect(row, 'restore-owner', ctx => this.d.owner.setSuppressed(ctx, { source: row.source, suppressed: false }));
    await this.#effect(row, 'restore-queue', ctx => this.d.queue.release(ctx, {
      source: row.source, target: row.source, mode: 'restore-in-place',
      preserveMessageIds: true, preserveRecordMap: true, resendWritten: false,
    }));
    const interrupted = Object.entries(row.effects).some(([name, effect]) => name.endsWith(':escape') && effect.status === 'done');
    await this.#save(row, { recovery: { inPlaceRestored: true }, failure: { ...row.failure,
      notice: RESTORED_NOTICE + (interrupted ? '。Claude 当前这一轮已被中断' : '') } });
  }
}
