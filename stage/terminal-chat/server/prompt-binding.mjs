// One admission per session remains held until its actual ACP RPC is serialized.
export class PromptBinding {
  constructor({timeoutMs = 30000} = {}) {
    this.lane = Promise.resolve();
    this.pending = null;
    this.closed = false;
    this.timeoutMs = timeoutMs;
  }
  admit(clientMessageId, send) {
    const operation = this.lane.then(async () => {
      if (this.closed) throw Error('Prompt transport is closed');
      let resolveSerialized, rejectAdmission;
      const serialized = new Promise(resolve => {resolveSerialized = resolve;});
      const aborted = new Promise((resolve, reject) => {rejectAdmission = reject;});
      void serialized.catch(() => {});
      void aborted.catch(() => {});
      const timer = setTimeout(() => this.close(Error('ACP prompt serialization timed out')), this.timeoutMs);
      this.pending = {clientMessageId, resolve: resolveSerialized, reject: rejectAdmission, serialized:false};
      try {
        const sent = Promise.resolve().then(send);
        await Promise.race([Promise.all([sent, serialized]), aborted]);
      } catch (error) {
        this.close(error);
        throw error;
      } finally {
        clearTimeout(timer);
        this.pending = null;
      }
    });
    this.lane = operation.catch(() => {});
    return operation;
  }
  serialize(message) {
    if (this.closed) throw Error('Prompt transport is closed');
    if (message.method !== 'session/prompt') return message;
    if (!this.pending || message.id === undefined) throw Error('ACP prompt has no admitted identity');
    if (message.params.messageId && message.params.messageId !== this.pending.clientMessageId) throw Error('ACP prompt identity conflicts with admission');
    const value = {...message, params: {...message.params, messageId: this.pending.clientMessageId}};
    this.pending.serialized = true;
    this.pending.resolve({rpcId: message.id});
    return value;
  }
  close(error = Error('Prompt transport closed before serialization')) {
    this.closed = true;
    if(!this.pending?.serialized)this.pending?.reject(error);
  }
}
