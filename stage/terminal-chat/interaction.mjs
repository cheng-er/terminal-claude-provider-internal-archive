import {noticeUpdate} from './server/notice-transformer.mjs';
import { randomUUID } from 'node:crypto';

export const TERMINAL_NOTICE = 'Claude 的提问含自由填写或无法显示的格式，已请它改在正文里问。';
export const QUESTION_DENY_REASON = '这个界面不支持自由填写或无法显示的提问格式。请改为在回复正文里写出问题和选项，用户会在下一条消息里回答。';
export function denyHook(event,reason){return {hookSpecificOutput:event==='PermissionRequest'?{hookEventName:event,decision:{behavior:'deny',message:reason}}:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}};}
const identityKeys = ['sessionId', 'claudeSessionId', 'terminalId', 'runEpoch'];
const sameIdentity = (a, b) => a && b && identityKeys.every(key => a[key] === b[key]);

// One instance belongs to one HTTP request. State changes have no await points.
// The coordinator must call refresh on epoch/session events, terminalHandled on
// a correlated local resolution/HTTP disconnect, and cancel on transport closure.
export class Interaction {
  #state = 'pending';
  #resolve;
  #timer;
  #completion;
  #started = false;
  #deps;
  #context;
  #abort = new AbortController();

  constructor({ hook, context, hookTimeoutSeconds, receivedAt, managed=false }, deps, namespace) {
    if (typeof deps?.getContext !== 'function') throw new TypeError('getContext is required');
    if (!context || identityKeys.some(key => context[key] === undefined || context[key] === null) ||
        identityKeys.slice(0, 3).some(key => typeof context[key] !== 'string' || !context[key]) ||
        !['string', 'number'].includes(typeof context.runEpoch) ||
        (typeof context.runEpoch === 'number' && !Number.isSafeInteger(context.runEpoch))) throw new TypeError('Complete terminal/session/run binding is required');
    if (hook?.session_id !== context.claudeSessionId) throw new TypeError('Hook session does not match binding');
    if (!Number.isFinite(hookTimeoutSeconds) || hookTimeoutSeconds <= 5 || hookTimeoutSeconds * 1000 > 2147483647) throw new RangeError('hookTimeoutSeconds must be > 5 and fit a timer');
    this.#deps = { now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout, ...deps };
    this.#context = Object.freeze({ ...context });
    this.managed=managed;this.hookEvent=hook.hook_event_name;
    const start = receivedAt ?? this.#deps.now();
    if (!Number.isFinite(start) || start > this.#deps.now()) throw new RangeError('receivedAt must be a finite arrival timestamp, not in the future');
    this.deadline = start + (hookTimeoutSeconds - 5) * 1000;
    this.requestId = `${namespace}:${randomUUID()}`;
    this.toolCallId = typeof hook.tool_use_id === 'string' && hook.tool_use_id ? hook.tool_use_id : this.requestId;
    this.result = new Promise(resolve => { this.#resolve = resolve; });
    if (this.refresh()) this.#timer = this.#deps.setTimer(() => this.refresh(), Math.max(0, this.deadline - this.#deps.now()));
  }

  get state() { return this.#state; }
  get signal() { return this.#abort.signal; }
  get context() { return this.#context; }

  refresh() {
    if (this.#state !== 'pending') return false;
    const live = this.#deps.getContext();
    if (!sameIdentity(live, this.#context) || live.active === false) { this.cancel('binding_changed'); return false; }
    if (this.#deps.now() >= this.deadline) { this.settle('expired', this.managed?denyHook(this.hookEvent,'用户没有在期限内回应'):'', 'deadline', this.managed?'已过期，已拒绝；可以让 Claude 重试':'已过期，请到终端处理'); return false; }
    return true;
  }

  accepts(identity) { return this.refresh() && sameIdentity(identity, this.#context); }

  settle(state, body, reason, statusText, error, detail) {
    if (this.#state !== 'pending') return false;
    this.#state = state;
    if (this.#timer !== undefined) this.#deps.clearTimer(this.#timer);
    const update = { sessionUpdate: 'tool_call_update', toolCallId: this.toolCallId, title:statusText, kind:'other', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: statusText+(detail?'\n'+detail:'') } }] };
    const notice = reason === 'unsupported_question' ? noticeUpdate('warning','聊天无法显示这个多选问题。请到终端回答后再继续。',undefined,'notice:'+this.requestId) : undefined;
    this.#completion = Object.freeze({ requestId: this.requestId, state, reason, body, statusText, update, ...(notice ? { notice } : {}), ...(error ? { error } : {}) });
    this.#resolve(this.#completion);
    this.#abort.abort(reason);
    return true;
  }

  cancel(reason = 'cancelled', error) { return this.settle('cancelled', this.managed?denyHook(this.hookEvent,'审批或提问已取消，请重试'):'', reason, this.managed?'已取消，已拒绝；可以让 Claude 重试':'已取消，请到终端处理', error); }
  terminalHandled() { return this.settle('cancelled', '', 'terminal_handled', this.managed?'已取消':'已在终端处理'); }
  handoff() { return this.settle('cancelled', denyHook('PreToolUse',QUESTION_DENY_REASON), 'unsupported_question', TERMINAL_NOTICE); }

  runChooser(drive) {
    if (!this.#started && this.refresh()) {
      if (typeof this.#deps.requestPermission !== 'function') throw new TypeError('requestPermission is required to run a chooser');
      this.#started = true;
      Promise.resolve().then(() => drive((params) => this.#deps.requestPermission(params, { signal: this.signal, deadline: this.deadline, requestId: this.requestId })))
        .catch(error => { if (this.#state === 'pending') this.cancel('chooser_error', error); });
    }
    return this.result;
  }
}

export function selectedOption(response) {
  return response?.outcome?.outcome === 'selected' ? response.outcome.optionId : undefined;
}
export const chooserCancelled = response => response?.outcome?.outcome === 'cancelled';
export const textContent = text => ({ type: 'content', content: { type: 'text', text } });
