// A mapper instance is scoped to a single Claude session/run and replay cursor.
export class ThinkingMapper {
  #blocks = new Map();
  observe(record) {
    if (record?.type !== 'assistant' || record.isSidechain || !Array.isArray(record.message?.content)) return [];
    const id = record.message.id ?? record.uuid;
    if (!id) return [];
    const updates = [];
    for (const [index, block] of record.message.content.entries()) {
      if (block?.type !== 'thinking' || typeof block.thinking !== 'string' || !block.thinking) continue;
      const key = `${id}:${(record.apiBlockIndex ?? 0) + index}`, previous = this.#blocks.get(key) ?? '';
      // Append-only transcript blocks: revisions are not additional thoughts.
      if (!block.thinking.startsWith(previous)) continue;
      this.#blocks.set(key, block.thinking);
      const text = block.thinking.slice(previous.length);
      if (text) updates.push({ sessionUpdate: 'agent_thought_chunk', messageId: `thought:${key}`, content: { type: 'text', text } });
    }
    return updates;
  }
  reset() { this.#blocks.clear(); }
}
