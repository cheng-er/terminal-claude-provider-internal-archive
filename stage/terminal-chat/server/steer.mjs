const STEER_METHOD = '_terminal_chat/steer';
const STEER_RESULT_METHOD = '_terminal_chat/steer_result';
export const STEER_TIMEOUT_MS = 5000;

function toSteerPrompt(prompt) {
  if (!prompt || typeof prompt !== 'object') {
    return {error: '无效的插入消息请求'};
  }
  if (prompt.outputSchema !== undefined) {
    return {error: '带结构化输出约束的消息不能插入当前轮次'};
  }
  if (prompt.input?.type !== 'message') {
    return {error: '命令消息不能插入当前轮次'};
  }
  const content = prompt.input.content;
  if (!Array.isArray(content) || content.length === 0) {
    return {error: '没有可插入的消息内容'};
  }
  const blocks = [];
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      blocks.push({type: 'text', text: part.text});
    } else if (part?.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string') {
      blocks.push({type: 'image', data: part.data, mimeType: part.mimeType});
    } else {
      return {error: '消息包含不支持的内容或附件类型，无法插入当前轮次'};
    }
  }
  return {blocks};
}

export class SteerSession {
  constructor(sessionId, emit, {enabled = false, timeoutMs = STEER_TIMEOUT_MS, hasPendingPermissions = () => false} = {}) {
    this.sessionId = sessionId;
    this.emit = emit;
    this.enabled = enabled;
    this.timeoutMs = timeoutMs;
    this.hasPendingPermissions = hasPendingPermissions;
    this.nativeSession = null;
    this.send = null;
    this.activeTurnId = null;
    this.turnEpoch = 0;
    this.pending = new Map();
    this.settled = new Set();
    this.lane = Promise.resolve();
  }

  open(nativeSession, send, failTransport) {
    this.closing = false;
    this.nativeSession = nativeSession;
    this.send = send;
    this.failTransport = failTransport;
  }

  observeTurn(event) {
    if (!event || event.type !== 'session.turn' || event.sessionId !== this.sessionId) return;
    if (event.state === 'started') {
      if (this.activeTurnId !== event.turnId) {
        this.activeTurnId = event.turnId;
        this.turnEpoch++;
      }
    } else if (this.activeTurnId === event.turnId) {
      this.activeTurnId = null;
      this.turnEpoch++;
    }
  }

  hasActiveTurn() {
    return typeof this.activeTurnId === 'string' && this.activeTurnId.length > 0;
  }

  recordSettled(clientMessageId, result) {
    this.settled.add(clientMessageId);
    while (!this.closing && this.settled.size > 1024) this.settled.delete(this.settled.values().next().value);
    this.emit({
      type: 'session.prompt_result',
      sessionId: this.sessionId,
      clientMessageId,
      result,
    });
  }

  settle(clientMessageId, result) {
    const entry = this.pending.get(clientMessageId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.pending.delete(clientMessageId);
    this.recordSettled(clientMessageId, result);
    entry.resolve();
  }

  reject(clientMessageId, message) {
    if (typeof clientMessageId !== 'string' || !clientMessageId) return;
    if (this.settled.has(clientMessageId)) return;
    if (this.pending.has(clientMessageId)) {
      this.settle(clientMessageId, {
        type: 'failed',
        error: {code: 'STEER_UNAVAILABLE', message},
      });
      return;
    }
    this.recordSettled(clientMessageId, {
      type: 'failed',
      error: {code: 'STEER_UNAVAILABLE', message},
    });
  }

  submit(input) {
    const clientMessageId = input?.prompt?.clientMessageId;
    if (typeof clientMessageId !== 'string' || !clientMessageId) return Promise.resolve();
    const existing = this.pending.get(clientMessageId);
    if (existing) return existing.promise;
    if (this.settled.has(clientMessageId)) return Promise.resolve();
    const admittedActive = this.hasActiveTurn();
    const admittedTurnId = this.activeTurnId;
    const admittedTurnEpoch = this.turnEpoch;
    const {promise, resolve} = Promise.withResolvers();
    const deadline = Date.now() + this.timeoutMs;
    const entry = {promise, resolve, timer: null, expectedTurnId: admittedTurnId, turnEpoch: admittedTurnEpoch, send: null, written: false, reply: null};
    const fail = message => this.settle(clientMessageId, {
      type: 'failed',
      error: {code: 'STEER_UNAVAILABLE', message},
    });
    entry.timer = setTimeout(() => {
      if (entry.send && !entry.written && entry.send === this.send) {
        this.failTransport?.(Error('Steer write timed out'));
        this.close(entry.send, '等待桥接确认插入超时');
      } else fail('等待桥接确认插入超时');
    }, this.timeoutMs);
    this.pending.set(clientMessageId, entry);
    const task = this.lane.then(async () => {
      if (this.pending.get(clientMessageId) !== entry) return;
      if (!this.enabled) {
        fail('当前宿主未协商 prompt.steer 能力');
        return;
      }
      if (!admittedActive) {
        fail('当前没有进行中的轮次，无法插入消息');
        return;
      }
      if (!this.hasActiveTurn() || this.activeTurnId !== entry.expectedTurnId || this.turnEpoch !== entry.turnEpoch) {
        fail('当前轮次已结束或已切换，无法插入消息');
        return;
      }
      if (this.hasPendingPermissions()) {
        fail('当前有待确认的权限或提问卡片，无法插入消息');
        return;
      }
      const converted = toSteerPrompt(input.prompt);
      if (converted.error) {
        fail(converted.error);
        return;
      }
      if (!this.send || !this.nativeSession) {
        fail('桥接连接尚未就绪或已关闭，无法插入消息');
        return;
      }
      const expectedTurnId = entry.expectedTurnId;
      const bridgeMargin = Math.min(250, Math.floor(this.timeoutMs / 4));
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        fail('等待桥接确认插入超时');
        return;
      }
      const ttlMs = Math.max(1, remaining - bridgeMargin);
      const expiresAt = Date.now() + ttlMs;
      entry.send = this.send;
      try {
        const sending = entry.send({
          jsonrpc: '2.0',
          method: STEER_METHOD,
          params: {
            sessionId: this.nativeSession,
            clientMessageId,
            expectedTurnId,
            expiresAt,
            ttlMs,
            prompt: converted.blocks,
          },
        });
        await Promise.race([sending, entry.promise]);
      } catch {
        fail('发送插入请求到桥接失败');
        return;
      }
      if (this.pending.get(clientMessageId) !== entry) return;
      entry.written = true;
      if (entry.reply) this.receive(STEER_RESULT_METHOD, entry.reply, entry.send);
      await entry.promise;
    });
    this.lane = task.catch(() => {});
    return entry.promise;
  }

  receive(method, params, owner = this.send) {
    if (method !== STEER_RESULT_METHOD) return false;
    const clientMessageId = params?.clientMessageId;
    if (typeof clientMessageId !== 'string' || !clientMessageId) return true;
    const entry = this.pending.get(clientMessageId);
    if (!entry?.send || entry.send !== owner || owner !== this.send) return true;
    if (params?.sessionId && this.nativeSession && params.sessionId !== this.nativeSession) return true;
    if (!entry.written) {
      entry.reply ??= params;
      return true;
    }
    if (params?.accepted === true) {
      this.settle(clientMessageId, {type: 'steer', turnId: entry.expectedTurnId});
    } else {
      const reason = typeof params?.reason === 'string' && params.reason.trim()
        ? params.reason
        : '当前状态无法插入消息';
      this.settle(clientMessageId, {
        type: 'failed',
        error: {code: 'STEER_UNAVAILABLE', message: reason},
      });
    }
    return true;
  }

  close(owner, message = '桥接连接已关闭，无法插入消息') {
    if (owner && this.send && owner !== this.send) return;
    this.closing = true;
    this.nativeSession = null;
    this.send = null;
    this.failTransport = null;
    for (const id of [...this.pending.keys()]) {
      this.settle(id, {
        type: 'failed',
        error: {code: 'STEER_UNAVAILABLE', message},
      });
    }
  }
}

export function steerConnector(connect, steer) {
  const wrapped = async () => {
    const stream = await connect();
    const reader = stream.readable.getReader();
    const writer = stream.writable.getWriter();
    const send = message => writer.write(message);
    const failTransport = error => connect.fail?.(error);
    let opening, nativeSession;
    return {
      readable: new ReadableStream({
        async pull(controller) {
          try {
            for (;;) {
              const {value, done} = await reader.read();
              if (done) {
                steer.close(send);
                controller.close();
                return;
              }
              if (opening !== undefined && value.id === opening && !value.method) {
                opening = undefined;
                nativeSession = value.result?.sessionId;
                if (nativeSession) steer.open(nativeSession, send, failTransport);
              }
              if (!steer.receive(value.method, value.params, send)) {
                controller.enqueue(value);
                return;
              }
            }
          } catch (error) {
            steer.close(send);
            controller.error(error);
          }
        },
        cancel(reason) {
          steer.close(send);
          return reader.cancel(reason);
        },
      }),
      writable: new WritableStream({
        write(message) {
          if (message.method === 'session/new') opening = message.id;
          if (message.method === 'session/load') {
            nativeSession = message.params.sessionId;
            steer.open(nativeSession, send, failTransport);
          }
          if (message.method === 'session/prompt' && steer.activeTurnId && message.params && !message.params.turnId) {
            return send({...message, params: {...message.params, turnId: steer.activeTurnId}});
          }
          return send(message);
        },
        close() {
          steer.close(send);
          return writer.close();
        },
        abort(reason) {
          steer.close(send);
          return writer.abort(reason);
        },
      }),
    };
  };
  return Object.assign(wrapped, {
    shutdown: async (pluginShutdown = false, explicitClose = false) => {
      steer.close();
      await connect.shutdown(pluginShutdown, explicitClose);
    },
    forceShutdown: pluginShutdown => connect.forceShutdown(pluginShutdown),
    exitStatus: () => connect.exitStatus(),
    waitForExit: () => connect.waitForExit(),
  });
}
