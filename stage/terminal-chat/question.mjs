import { Interaction, selectedOption, chooserCancelled, textContent } from './interaction.mjs';

function needsFreeText(option){
  const label=option.label,text=label+' '+(option.description??'');
  if(!/\bother\b|\bcustom\b|\bsomething else\b|其他|自定义/i.test(label))return false;
  const affirmative=text.replace(/(?:无需|不用|不必|不需要)(?:额外|另外|再)?(?:填写|输入|说明|自己写)|\bno need to (?:specify|fill(?: in)?|enter|type|write|explain)\b/gi,'');
  return /\bspecify\b|\bfill\b|\benter\b|\btype\b|\bwrite\b|填写|输入|说明|自己写/i.test(affirmative);
}

const supported = questions => Array.isArray(questions) && questions.length > 0 &&
  new Set(questions.map(q => q?.question)).size === questions.length && questions.every(q =>
    q && typeof q.question === 'string' && q.question.trim() && (q.multiSelect === undefined || typeof q.multiSelect === 'boolean') && !q.allowFreeText && !q.freeText && !q.allowOther && !q.allowCustomAnswer && !['text','freeform'].includes(q.type) &&
    Array.isArray(q.options) && q.options.length >= 2 && q.options.every(o => o && typeof o.label === 'string' && o.label.trim()) &&
    new Set(q.options.map(o => o.label)).size === q.options.length && q.options.every(o=>!o.allowFreeText&&!o.freeText&&!['text','freeform'].includes(o.type)&&!needsFreeText(o)));

export function createQuestionRequest(options, deps) {
  if (options.hook?.hook_event_name !== 'PreToolUse' || options.hook.tool_name !== 'AskUserQuestion') throw new TypeError('Expected PreToolUse AskUserQuestion hook');
  return new QuestionRequest(options, deps);
}

class QuestionRequest extends Interaction {
  #input;
  #index = 0;
  #revision = 0;
  #selected = new Set();
  #answers = Object.create(null);
  constructor(options, deps) {
    super(options, deps, 'question-display');
    this.#input = structuredClone(options.hook.tool_input ?? {});
    if (!supported(this.#input.questions)) this.handoff();
  }
  // Mailbox questionIndex is the card revision, including every multi-select toggle.
  get questionIndex() { return this.#revision; }
  get params() {
    const q = this.#input.questions?.[this.#index];
    if (!q || this.state !== 'pending') return null;
    const title=q.question+(q.multiSelect?'\n已选：'+(q.options.filter((_,i)=>this.#selected.has(i)).map(o=>o.label).join('、')||'无'):'');
    const choices=q.options.map((o,i)=>({optionId:`${this.requestId}:${this.#revision}:${i}`,name:(q.multiSelect?(this.#selected.has(i)?'取消 ':'选 '):'')+o.label,kind:'allow_once'}));
    if(q.multiSelect&&this.#selected.size)choices.push({optionId:`${this.requestId}:${this.#revision}:submit`,name:'提交',kind:'allow_once'});
    const descriptions=q.options.filter(o=>o.description).map(o=>`· ${o.label}：${o.description}`).join('\n');
    // Empty chooser content falls back to rawInput JSON in Paseo 0.15.2.
    const detail=descriptions||(q.multiSelect?'选择所需选项后提交。':'请选择下方选项。');
    return {
      sessionId: this.context.sessionId,
      toolCall: { toolCallId: this.toolCallId, title, kind: 'other', status: 'pending', rawInput: structuredClone(q), content: [textContent(detail)] },
      options: choices,
    };
  }
  answer(response, identity, questionIndex) {
    if (!this.accepts(identity) || questionIndex !== this.#revision) return false;
    if (chooserCancelled(response)) return this.cancel('chooser_cancelled');
    const selected = this.params.options.findIndex(o => o.optionId === selectedOption(response));
    if (selected < 0) return false;
    const q = this.#input.questions[this.#index];
    if(q.multiSelect){
      if(this.params.options[selected].optionId.endsWith(':submit')){
        if(!this.#selected.size)return false;
        this.#answers[q.question]=q.options.filter((_,i)=>this.#selected.has(i)).map(o=>o.label).join(', ');
      }else{if(this.#selected.has(selected))this.#selected.delete(selected);else this.#selected.add(selected);this.#revision++;return true;}
    }else this.#answers[q.question] = q.options[selected].label;
    this.#index++;
    this.#revision++;this.#selected.clear();
    if (this.#index === this.#input.questions.length) {
      this.settle('answered', { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...this.#input, answers: { ...this.#answers } } } }, 'user_answer', '已回答');
    }
    return true;
  }
  run() {
    return this.runChooser(async request => {
      while (this.refresh()) {
        const index = this.#revision;
        const response = await request(this.params);
        if (!this.answer(response, this.context, index)) { if (this.state === 'pending') this.cancel('invalid_choice'); break; }
      }
    });
  }
}
