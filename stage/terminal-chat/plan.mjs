import { ClaudeTaskState } from './vendor/task-state.mjs';

const names = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList']);
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
function resultValue(record, block, count) {
  if (count === 1) {
    const structured = object(record.toolUseResult ?? record.tool_use_result);
    if (structured) return structured;
  }
  const text = typeof block.content === 'string' ? block.content : undefined;
  if (text?.trimStart().startsWith('{')) {
    try { return object(JSON.parse(text)); } catch { /* Tool text is allowed to be non-JSON. */ }
  }
  return undefined;
}

export class PlanMapper {
  #tasks = new ClaudeTaskState();
  #calls = new Map();
  #finished = new Set();
  #snapshot = null;
  observe(record) {
    if (!record || record.isSidechain || !Array.isArray(record.message?.content)) return [];
    if (record.type === 'assistant') {
      for (const b of record.message.content) if (b?.type === 'tool_use' && b.id && names.has(b.name) && !this.#finished.has(b.id)) this.#calls.set(b.id, structuredClone(b));
      return [];
    }
    if (record.type !== 'user') return [];
    const results = record.message.content.filter(b => b?.type === 'tool_result'), updates = [];
    for (const b of results) {
      const call = this.#calls.get(b.tool_use_id);
      if (!call || this.#finished.has(b.tool_use_id)) continue;
      this.#calls.delete(b.tool_use_id); this.#finished.add(b.tool_use_id);
      const value = resultValue(record, b, results.length);
      if (b.is_error || value?.success === false) continue;
      // Vendor applies TodoWrite on tool_use. Delay that observation until success.
      const legacy = this.#tasks.observe({ type: 'assistant', message: { content: [call] } });
      const snapshot = this.#tasks.observe({ type: 'user', message: { content: [b] }, toolUseResult: value }) ?? legacy;
      if (!snapshot) continue;
      const update = { sessionUpdate: 'plan', entries: snapshot.items.map(item => ({ content: item.text, status: item.status ?? (item.completed ? 'completed' : 'pending'), priority: 'medium' })) };
      this.#snapshot = update; updates.push(structuredClone(update));
    }
    return updates;
  }
  snapshot() { return structuredClone(this.#snapshot); }
  reset() { this.#tasks.reset(); this.#calls.clear(); this.#finished.clear(); this.#snapshot = null; }
}
