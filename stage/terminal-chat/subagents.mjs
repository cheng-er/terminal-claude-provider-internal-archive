const targetKeys = ['file_path', 'path', 'command', 'pattern', 'query', 'url', 'description'];
const statusIcons = {running:'⋯', complete:'✓', failed:'✗'};

function clip(text, limit) {
  if (typeof text !== 'string') return '';
  return text.length <= limit ? text : text.slice(0,limit - 1).replace(/[\uD800-\uDBFF]$/u,'') + '…';
}

function line(text, limit) {
  return typeof text === 'string' ? clip(text.trim().replace(/\s+/g,' '),limit) : '';
}

function target(input) {
  for (const key of targetKeys) {
    const value = line(input?.[key],80);
    if (value) return value;
  }
  return '';
}

function errorText(content) {
  const text = Array.isArray(content) ? content.find(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim())?.text : content;
  return line(text,80);
}

export class SubagentProgress {
  constructor() { this.agents = new Map(); }

  observe(record, meta = {}) {
    const agentId = meta.agentId ?? record?.agentId;
    if (typeof agentId !== 'string' || !agentId) return null;
    let state = this.agents.get(agentId);
    if (!state) {
      state = {agentId, items:new Map(), seen:new Set()};
      this.agents.set(agentId,state);
    }
    if (meta.toolUseId) state.toolUseId = meta.toolUseId;
    if (!record) return state;
    const id = record.uuid ?? record.id;
    if (!id || state.seen.has(id)) return state;
    state.seen.add(id);
    const blocks = record.message?.content ?? record.content;
    if (Array.isArray(blocks)) for (const block of blocks) {
      if (block?.type === 'tool_result') {
        const item = state.items.get(block.tool_use_id);
        if (!item) continue;
        item.status = block.is_error ? 'failed' : 'complete';
        item.error = block.is_error ? errorText(block.content) : '';
      } else if (record.type === 'assistant') {
        if (block?.type === 'tool_use') {
          state.items.set(block.id,{name:line(block.name,52) || '工具', target:target(block.input), status:'running'});
        } else if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          state.reply = clip(block.text,1200);
          state.thinking = '';
        } else if (block?.type === 'thinking' && !state.reply) {
          state.thinking = line(block.thinking,120);
        }
      }
    }
    while (state.items.size > 100) state.items.delete(state.items.keys().next().value);
    while (state.seen.size > 4000) state.seen.delete(state.seen.values().next().value);
    return state;
  }

  render(state) {
    const tools = [...state.items.values()], lines = [];
    if (tools.length) {
      const complete = tools.filter(tool => tool.status === 'complete').length;
      const running = tools.filter(tool => tool.status === 'running').length;
      const failed = tools.length - complete - running;
      lines.push(`子智能体进度：已完成 ${complete}/${tools.length} 步工具${running ? '，' + running + ' 步进行中' : ''}${failed ? '（失败 ' + failed + ' 步）' : ''}`);
      if (tools.length > 12) lines.push('已省略 ' + (tools.length - 12) + ' 步');
      for (const tool of tools.slice(-12)) {
        lines.push(statusIcons[tool.status] + ' ' + tool.name + (tool.target ? ' · ' + tool.target : ''));
        if (tool.error) lines.push('错误：' + tool.error);
      }
    }
    if (state.reply) lines.push('回复：' + state.reply);
    else if (state.thinking) lines.push('思考：' + state.thinking);
    return lines.join('\n').slice(0,4000);
  }
}
