import {emitDiagnostic} from './diagnostic-outlet.ts';
import {buildToolDetail} from './tool-detail-transformer.mjs';

const bind = '_terminal_chat/permission_bind';
const show = '_terminal_chat/permission_requested';
const withdraw = '_terminal_chat/permission_resolved';
const reply = '_terminal_chat/permission_reply';
const cardId = ({runId, requestId, questionIndex}) => `permission:${runId}:${requestId}:${questionIndex}`;
const key = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const behavior = option => option.kind.startsWith('allow') ? 'allow' : 'deny';
function approvalToolName({name, title, rawInput}) {
  if(name)return name;
  if(typeof rawInput?.command==='string')return 'Bash';
  if(Array.isArray(rawInput?.edits))return 'MultiEdit';
  if(typeof rawInput?.old_string==='string')return 'Edit';
  if(typeof rawInput?.file_path==='string')return typeof rawInput.content==='string'?'Write':'Read';
  if(typeof rawInput?.plan==='string')return 'ExitPlanMode';
  return title;
}

export class ApprovalCards {
  constructor(sessionId, emit, diagnostic) {
    this.sessionId = sessionId;
    this.emit = emit;
    this.diagnostics = new Map();
    this.diagnostic = code => {
      this.diagnostics.set(code, (this.diagnostics.get(code) ?? 0) + 1);
      emitDiagnostic('TYPE');
      diagnostic?.(code);
    };
    this.pending = new Map();
    this.retiredRuns = new Set();
    this.seen = new Set();
  }

  open(nativeSession, send) {
    this.nativeSession = nativeSession;
    this.send = send;
  }

  resolve(id, error) {
    const card = this.pending.get(id);
    if (!this.pending.delete(id)) return;
    if (error) card.answering?.reject(error);
    else card.answering?.resolve();
    card.answering = null;
    this.emit({type:'session.permission_resolved', sessionId:this.sessionId, permissionId:id});
  }

  close(owner) {
    if (owner && this.send && owner !== this.send) return;
    this.nativeSession = null;
    this.send = null;
    for (const id of this.pending.keys()) this.resolve(id, Error('Approval transport closed'));
  }

  receive(method, params) {
    if (method !== bind && method !== show && method !== withdraw) return false;
    if (!this.nativeSession || params?.sessionId !== this.nativeSession || !key(params.runId)) {
      this.diagnostic('APPROVAL_BINDING_MISMATCH');
      return true;
    }
    if (method === bind) {
      if (this.retiredRuns.has(params.runId)) {
        this.diagnostic('APPROVAL_RETIRED_RUN');
      } else if (params.runId !== this.runId) {
        if (this.runId) this.retiredRuns.add(this.runId);
        for (const id of this.pending.keys()) this.resolve(id);
        this.runId = params.runId;
      }
      return true;
    }
    if (params.runId !== this.runId || !key(params.requestId) ||
        !Number.isSafeInteger(params.questionIndex) || params.questionIndex < 0) {
      this.diagnostic('APPROVAL_BINDING_MISMATCH');
      return true;
    }
    const id = cardId(params);
    if (method === withdraw) {
      if (!this.seen.has(id)) this.diagnostic('APPROVAL_UNKNOWN_REQUEST');
      this.resolve(id);
      return true;
    }
    const {toolCall, options} = params;
    if (!toolCall || typeof toolCall.title !== 'string' || !Array.isArray(options) ||
        !options.length || options.some(o => typeof o?.optionId !== 'string' ||
          typeof o.name !== 'string' || !['allow_once','allow_always','reject_once','reject_always'].includes(o.kind)) ||
        new Set(options.map(o => o.optionId)).size !== options.length) {
      this.diagnostic('APPROVAL_INVALID_CARD');
      return true;
    }
    if (this.seen.has(id)) {
      if (!this.pending.has(id)) this.diagnostic('APPROVAL_SETTLED_REPLAY');
      return true;
    }
    this.seen.add(id);
    const binding = {sessionId:params.sessionId, runId:params.runId, requestId:params.requestId, questionIndex:params.questionIndex};
    this.pending.set(id, {binding, options, answering:null});
    const built = buildToolDetail(approvalToolName(toolCall), toolCall.rawInput, toolCall.rawOutput);
    const descriptions = toolCall.content?.map(item => item?.content?.text).filter(value => typeof value === 'string');
    const json = built && descriptions?.length ? JSON.stringify(toolCall.rawInput, null, 2) : undefined;
    const command = toolCall.rawInput?.command;
    const shellPreview = json !== undefined && typeof command === 'string' ? '$ ' + command + '\n\n' + json : undefined;
    const description = descriptions?.filter(value => value !== json && value !== shellPreview).join('\n');
    this.emit({type:'session.permission', sessionId:this.sessionId, request:{
      id, kind:'tool', name:toolCall.title, title:toolCall.title,
      input:toolCall.rawInput,
      ...(built ? {detail:built.detail} : {}),
      ...(description ? {description} : {}),
      actions:options.map(o => ({id:o.optionId, label:o.name, behavior:behavior(o)})),
    }});
    return true;
  }

  async answer({sessionId, permissionId, response}) {
    const card = this.pending.get(permissionId);
    if (sessionId !== this.sessionId || !this.seen.has(permissionId)) {
      this.diagnostic('APPROVAL_UNKNOWN_REQUEST');
      throw Error('Unknown ACP permission');
    }
    if (!card || !this.send) return;
    if (card.answering) return;
    const choice = response.selectedActionId === undefined
      ? card.options.find(o => behavior(o) === response.behavior)
      : card.options.find(o => o.optionId === response.selectedActionId && behavior(o) === response.behavior);
    if (!choice && (response.selectedActionId !== undefined || response.behavior !== 'deny')) {
      this.diagnostic('APPROVAL_INVALID_ACTION');
      return;
    }
    const outcome = choice ? {outcome:'selected', optionId:choice.optionId} : {outcome:'cancelled'};
    const answering = Promise.withResolvers();
    card.answering = answering;
    try {
      await Promise.race([
        answering.promise,
        Promise.resolve().then(() => {
          if (card.answering === answering) {
            return this.send({jsonrpc:'2.0', method:reply, params:{...card.binding, result:{outcome}}});
          }
        }),
      ]);
      if (this.pending.get(permissionId) === card) this.resolve(permissionId);
    } finally {
      card.answering = null;
    }
  }
}

export function approvalConnector(connect, cards) {
  const wrapped = async () => {
    const stream = await connect();
    const reader = stream.readable.getReader();
    const writer = stream.writable.getWriter();
    const send = message => writer.write(message);
    let opening, nativeSession;
    const early = [];
    return {
      readable: new ReadableStream({
        async pull(controller) {
          try {
            for (;;) {
              const {value,done} = await reader.read();
              if (done) {
                cards.close(send);
                controller.close();
                return;
              }
              if (opening !== undefined && value.id === opening && !value.method) {
                opening = undefined;
                nativeSession = value.result?.sessionId;
                if (nativeSession) cards.open(nativeSession, send);
                for (const notice of early.splice(0)) cards.receive(notice.method, notice.params);
              }
              if (!nativeSession && opening !== undefined && [bind,show,withdraw].includes(value.method)) {
                if (early.length < 128) early.push(value);
                continue;
              }
              if (!cards.receive(value.method, value.params)) {
                controller.enqueue(value);
                return;
              }
            }
          } catch (error) {
            cards.close(send);
            controller.error(error);
          }
        },
        cancel(reason) {
          cards.close(send);
          return reader.cancel(reason);
        },
      }),
      writable: new WritableStream({
        write(message) {
          if (message.method === 'session/new') opening = message.id;
          if (message.method === 'session/load') {
            nativeSession = message.params.sessionId;
            cards.open(nativeSession, send);
          }
          return send(message);
        },
        close() {
          cards.close(send);
          return writer.close();
        },
        abort(reason) {
          cards.close(send);
          return writer.abort(reason);
        },
      }),
    };
  };
  return Object.assign(wrapped, {fail:error=>connect.fail?.(error), shutdown: async (pluginShutdown=false,explicitClose=false) => {
    cards.close();
    await connect.shutdown(pluginShutdown,explicitClose);
  },forceShutdown:pluginShutdown=>connect.forceShutdown(pluginShutdown),exitStatus:()=>connect.exitStatus(),waitForExit:()=>connect.waitForExit()});
}
