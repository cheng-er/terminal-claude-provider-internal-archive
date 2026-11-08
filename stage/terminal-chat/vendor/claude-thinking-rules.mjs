import {CLAUDE_DISABLED_THINKING_OPTION_ID,CLAUDE_ULTRACODE_THINKING_OPTION_ID,resolveClaudeDisabledThinkingForModel} from "./claude-model-manifest.mjs";
import {THINKING_APPLIES_NEXT_TURN_NOTICE} from "./provider-notices.mjs";
function isClaudeThinkingEffort(value) {
    return (value === "low" ||
        value === "medium" ||
        value === "high" ||
        value === "xhigh" ||
        value === "max");
}
function isClaudeThinkingOption(value) {
    return (value === CLAUDE_DISABLED_THINKING_OPTION_ID ||
        value === CLAUDE_ULTRACODE_THINKING_OPTION_ID ||
        isClaudeThinkingEffort(value));
}
function assertClaudeThinkingOptionSupported(modelId, thinkingOptionId) {
    if (thinkingOptionId !== CLAUDE_DISABLED_THINKING_OPTION_ID ||
        resolveClaudeDisabledThinkingForModel(modelId).supported) {
        return;
    }
    throw new Error(`Thinking option '${thinkingOptionId}' is not available for model '${modelId ?? "default"}'`);
}
export async function setThinkingOption(thinkingOptionId) {
        const normalizedThinkingOptionId = typeof thinkingOptionId === "string" && thinkingOptionId.trim().length > 0
            ? thinkingOptionId
            : null;
        if (!normalizedThinkingOptionId || normalizedThinkingOptionId === "default") {
            this.config.thinkingOptionId = undefined;
        }
        else if (isClaudeThinkingOption(normalizedThinkingOptionId)) {
            assertClaudeThinkingOptionSupported(this.config.model, normalizedThinkingOptionId);
            this.config.thinkingOptionId = normalizedThinkingOptionId;
        }
        else {
            throw new Error(`Unknown thinking option: ${normalizedThinkingOptionId}`);
        }
        this.queryRestartNeeded = true;
        if (this.activeForegroundTurnId || this.autonomousTurn) {
            return THINKING_APPLIES_NEXT_TURN_NOTICE;
        }
    }
export {isClaudeThinkingEffort,isClaudeThinkingOption};
