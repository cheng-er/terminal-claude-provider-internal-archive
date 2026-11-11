// One admission per session remains held until its actual ACP RPC is serialized.
export class PromptBinding {
  constructor() {
    this.lane = Promise.resolve();
    this.pending = null;
    this.closed = false;
  }
  admit(clientMessageId, send) {
    const operation = this.lane.then(async () => {
      if (this.closed) throw Error('Prompt transport is closed');
      let resolve, reject;
      const serialized = new Promise((ok, fail) => {resolve = ok; reject = fail;});
      void serialized.catch(() => {});
      const timer = setTimeout(() => reject(Error('ACP prompt serialization timed out')), 30000);
      this.pending = {clientMessageId, resolve, reject};
      try {
        await send();
        await serialized;
      } finally {
        clearTimeout(timer);
        this.pending = null;
      }
    });
    this.lane = operation.catch(() => {});
    return operation;
  }
  serialize(message) {
    if (message.method !== 'session/prompt') return message;
    if (!this.pending || message.id === undefined) throw Error('ACP prompt has no admitted identity');
    if (message.params.messageId && message.params.messageId !== this.pending.clientMessageId) throw Error('ACP prompt identity conflicts with admission');
    const value = {...message, params: {...message.params, messageId: this.pending.clientMessageId}};
    this.pending.resolve({rpcId: message.id});
    return value;
  }
  close() {
    this.closed = true;
    this.pending?.reject(Error('Prompt transport closed before serialization'));
  }
}
