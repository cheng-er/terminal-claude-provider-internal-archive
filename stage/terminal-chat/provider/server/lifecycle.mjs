// The official ACP adapter retains timeline, tools, configuration and permission
// conversion. This boundary adds unsolicited terminal turns and stop confirmation.
import {randomUUID} from 'node:crypto';
export function wrapTerminalConnection(base, {stopTimeoutMs = 15000, generationFactory=randomUUID} = {}) {
  const listeners = new Set();
  const active = new Map();
  const interrupts = new Map();
  const generations = new Map();
  const ended = new Set();
  const emit = event => listeners.forEach(listener => listener(event));
  function finishInterrupt(sessionId) {
    const pending = interrupts.get(sessionId);
    if (!pending?.ack) return;
    clearTimeout(pending.timer);
    interrupts.delete(sessionId);
    emit(pending.ack);
  }
  function accept(event) {
    if (event.type === 'session.turn') {
      const key=JSON.stringify([event.sessionId,event.turnId]);
      if(ended.has(key))return;
      if (event.state === 'started') active.set(event.sessionId, event.turnId);
      else {
        if(active.get(event.sessionId)!==event.turnId)return;
        active.delete(event.sessionId);
        ended.add(key);
        if(ended.size>512)ended.delete(ended.values().next().value);
      }
      emit(event);
      if (!active.has(event.sessionId)) finishInterrupt(event.sessionId);
      return;
    }
    const pending = [...interrupts.values()].find(value => value.requestId === event.requestId);
    if(pending&&event.type==='request.failed'){
      clearTimeout(pending.timer);interrupts.delete(pending.sessionId);
      emit(event);return;
    }
    if (pending && event.type === 'request.completed') {
      pending.ack = event;
      if (!active.has(pending.sessionId)) finishInterrupt(pending.sessionId);
      return;
    }
    emit(event);
  }
  const unsubscribe = base.onEvent(accept);
  return {
    receive(event) {
      if (!['started', 'completed', 'failed', 'canceled'].includes(event.state) || typeof event.turnId !== 'string' || !Number.isSafeInteger(event.sequence) || typeof event.generation !== 'string') {
        throw Error('Invalid terminal lifecycle event');
      }
      const previous = generations.get(event.sessionId);
      if (!previous || previous.generation !== event.generation || event.sequence <= previous.sequence) return;
      generations.set(event.sessionId, {generation: event.generation, sequence: event.sequence});
      accept({type: 'session.turn', sessionId: event.sessionId, turnId: event.turnId, state: event.state, ...(event.error ? {error: event.error} : {})});
    },
    connection: {
      version: base.version,
      capabilities: base.capabilities,
      onEvent(listener) {listeners.add(listener); return () => listeners.delete(listener);},
      async send(input) {
        if (input.type === 'session.open') {
          const generation=generationFactory();
          generations.set(input.sessionId,{generation,sequence:0});
          input = {...input, config: {...input.config, env: {...input.config.env, TERMINAL_CHAT_FORMAL_PROVIDER: '1',TERMINAL_CHAT_LIFECYCLE_GENERATION:generation}}};
        }
        if (input.type === 'session.interrupt' && active.has(input.sessionId)) {
          if (interrupts.has(input.sessionId)) throw Error('Stop already pending');
          const timer = setTimeout(() => {
            interrupts.delete(input.sessionId);
            emit({type: 'request.failed', requestId: input.requestId, error: {message: 'Terminal stop was not confirmed', code: 'STOP_UNCONFIRMED'}});
          }, stopTimeoutMs);
          interrupts.set(input.sessionId, {requestId: input.requestId, sessionId: input.sessionId, timer});
        }
        try {await base.send(input);} catch (error) {
          const pending = interrupts.get(input.sessionId);
          if (pending?.requestId === input.requestId) {clearTimeout(pending.timer); interrupts.delete(input.sessionId);}
          throw error;
        }
      },
      async close() {
        unsubscribe();
        for (const pending of interrupts.values()) clearTimeout(pending.timer);
        interrupts.clear(); listeners.clear(); active.clear(); generations.clear();
        await base.close();
      },
    },
  };
}
