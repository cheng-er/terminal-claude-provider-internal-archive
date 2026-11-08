import { Interaction, selectedOption, chooserCancelled, textContent } from './interaction.mjs';
const toolKinds = new Map([['Bash', 'execute'], ['PowerShell', 'execute'], ['Read', 'read'], ['Write', 'edit'], ['Edit', 'edit']]);
// Same shape filter as Claude provider normalizePermissionUpdates/isPermissionUpdate.
const permissionUpdate = s => s && typeof s === 'object' && !Array.isArray(s) && ['addRules', 'replaceRules', 'removeRules'].includes(s.type) && Array.isArray(s.rules) && typeof s.behavior === 'string' && typeof s.destination === 'string';

export function createPermissionRequest(options, deps) {
  const { hook } = options;
  if (hook?.hook_event_name !== 'PermissionRequest' || typeof hook.tool_name !== 'string' || !hook.tool_name || !hook.tool_input || typeof hook.tool_input !== 'object' || Array.isArray(hook.tool_input)) throw new TypeError('Expected PermissionRequest hook JSON');
  return new PermissionRequest(options, deps);
}

class PermissionRequest extends Interaction {
  #params;
  #suggestions;
  #rulesText;
  constructor(options, deps) {
    super(options, deps, 'permission-display');
    const { hook } = options;
    this.#suggestions = Array.isArray(hook.permission_suggestions) ? structuredClone(hook.permission_suggestions.filter(permissionUpdate)) : [];
    const destinations = new Map([['session', '仅本次会话'], ['localSettings', '本项目，仅本机（.claude/settings.local.json）'], ['projectSettings', '本项目，随项目共享（.claude/settings.json）'], ['userSettings', '所有项目，写入全局配置 ~/.claude/settings.json']]);
    const rules = this.#suggestions.flatMap(s => {
      const scope = destinations.get(s.destination) ?? '未知存储位置（'+s.destination+'）';
      const action = ({addRules:'添加',replaceRules:'替换',removeRules:'移除'})[s.type],behavior=({allow:'允许',deny:'拒绝',ask:'询问'})[s.behavior]??s.behavior;
      return (s.rules.length?s.rules:[null]).map(rule => {
        const name=rule===null?'（空规则列表）':rule&&typeof rule.toolName==='string'?rule.toolName+(typeof rule.ruleContent==='string'?'('+rule.ruleContent+')':''):JSON.stringify(rule);
        return action+behavior+'规则：'+name+' → '+scope;
      });
    });
    this.#rulesText=rules.map((rule,i)=>(i+1)+'. '+rule).join('\n');
    const title = typeof hook.tool_input.description === 'string' ? hook.tool_input.description : hook.tool_name;
    const original = hook.tool_name==='ExitPlanMode'&&typeof hook.tool_input.plan==='string'?hook.tool_input.plan:JSON.stringify(hook.tool_input, null, 2);
    const preview = this.#suggestions.length&&typeof hook.tool_input.command==='string'?'$ '+hook.tool_input.command+'\n\n'+original:original;
    this.#params = {
      sessionId: this.context.sessionId,
      // File/shell permission previews can hide text content. Use the generic
      // text preview with the original command/file data and all saved rules.
      toolCall: { toolCallId: this.toolCallId, title, kind: this.#suggestions.length?'other':hook.tool_name==='ExitPlanMode'?'switch_mode':toolKinds.get(hook.tool_name) ?? 'other', status: 'pending', rawInput: structuredClone(hook.tool_input), content: [textContent(preview)] },
      options: [{ optionId: 'allow_once', name: '允许这一次', kind: 'allow_once' }, { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }],
    };
    if (this.#suggestions.length) {
      this.#params.toolCall.content.push(textContent('总是允许将保存以下 '+rules.length+' 条规则：\n'+this.#rulesText));
      this.#params.options.splice(1, 0, { optionId: 'allow_always', name: '总是允许（见上方 '+rules.length+' 条规则）', kind: 'allow_always' });
    }
  }
  get params() { return structuredClone(this.#params); }
  answer(response, identity) {
    if (!this.accepts(identity)) return false;
    if (chooserCancelled(response)) return this.cancel('chooser_cancelled');
    const id = selectedOption(response);
    if (!['allow_once', 'reject_once', ...(this.#suggestions.length ? ['allow_always'] : [])].includes(id)) return false;
    const behavior = id === 'reject_once' ? 'deny' : 'allow';
    const decision = { behavior, ...(id === 'allow_always' ? { updatedPermissions: structuredClone(this.#suggestions) } : {}) };
    return this.settle('answered', { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }, 'user_answer', id === 'allow_always' ? '已按 Claude 建议允许并保存权限' : behavior === 'allow' ? '已允许这一次' : '已拒绝', undefined, id==='allow_always'?this.#rulesText:undefined);
  }
  run() {
    return this.runChooser(async request => {
      if (!this.refresh()) return;
      const response = await request(this.params);
      if (!this.answer(response, this.context) && this.state === 'pending') this.cancel('invalid_choice');
    });
  }
}
