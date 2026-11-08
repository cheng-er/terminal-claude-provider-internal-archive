import { ThinkingMapper } from './thinking.mjs';
import { PlanMapper } from './plan.mjs';
import { UsageMapper } from './usage.mjs';

// Additional ACP updates only. Integrators keep the existing normalizer and
// publish path for user/text/general tool rows; do not emit ExitPlanMode twice.
export class TranscriptExtras {
  thinking = new ThinkingMapper();
  plan = new PlanMapper();
  usage;
  #exitPlans = new Set();
  #title;
  #customTitle;
  constructor(options = {}) { this.usage = new UsageMapper(options); }
  observe(record) {
    if (!record || record.isSidechain) return [];
    if(record.type==='ai-title'||record.type==='custom-title'){
      const raw=record.type==='custom-title'?record.customTitle:record.aiTitle;
      if(typeof raw!=='string'||!raw.trim())return [];
      if(record.type==='custom-title')this.#customTitle=raw.trim();
      const title=this.#customTitle??raw.trim();if(title===this.#title)return [];
      this.#title=title;return [{sessionUpdate:'session_info_update',title}];
    }
    const updates = [...this.thinking.observe(record), ...this.plan.observe(record)];
    if (record.type === 'assistant' && Array.isArray(record.message?.content)) {
      for (const b of record.message.content) {
        if (b?.type !== 'tool_use' || b.name !== 'ExitPlanMode' || !b.id || typeof b.input?.plan !== 'string' || this.#exitPlans.has(b.id)) continue;
        this.#exitPlans.add(b.id);
        updates.push({ sessionUpdate: 'tool_call', toolCallId: b.id, title: 'ExitPlanMode', kind: 'other', status: 'pending', rawInput: structuredClone(b.input), content: [{ type: 'content', content: { type: 'text', text: b.input.plan } }] });
      }
    }
    const usage = this.usage.observe(record); if (usage) updates.push(usage);
    return updates;
  }
  reset() { this.thinking.reset(); this.plan.reset(); this.usage.reset(); this.#exitPlans.clear();this.#title=undefined;this.#customTitle=undefined; }
}
