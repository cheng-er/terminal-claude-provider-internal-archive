const str = value => typeof value === 'string' ? value : undefined;
const num = value => Number.isFinite(value) ? value : undefined;

function contentText(content) {
  if (!Array.isArray(content)) return str(content);
  const texts = content.map(block => str(block?.content?.text ?? block?.text)).filter(v => v !== undefined);
  return texts.length ? texts.join('\n') : undefined;
}

export function buildToolDetail(toolName, input, output, content) {
  const name = str(toolName)?.match(/^\w+/)?.[0];
  const filePath = str(input?.file_path);
  const locations = filePath ? [filePath] : [];
  const text = str(output) ?? str(output?.content) ?? str(output?.stdout) ?? contentText(content);
  let detail;
  if (name === 'Read' && filePath) {
    detail = {type: 'read', filePath, content: text, offset: num(input.offset), limit: num(input.limit)};
  } else if (['Edit', 'MultiEdit', 'Write'].includes(name) && filePath) {
    const diffs = Array.isArray(content) ? content.filter(block => block?.type === 'diff') : [];
    const unifiedDiff = str(output?.unifiedDiff) ?? str(output?.diff);
    if (name === 'Write') {
      detail = {type: 'write', filePath, content: str(input.content) ?? text};
    } else if (name === 'MultiEdit' && Array.isArray(input.edits)) {
      const edits = input.edits.filter(e => typeof e?.old_string === 'string' && typeof e?.new_string === 'string');
      detail = {
        type: 'edit', filePath, unifiedDiff,
        oldString: edits.map(e => e.old_string).join('\n'), newString: edits.map(e => e.new_string).join('\n'),
      };
    } else {
      detail = {
        type: 'edit', filePath, unifiedDiff,
        oldString: str(input.old_string ?? diffs[0]?.oldText), newString: str(input.new_string ?? diffs[0]?.newText),
      };
    }
  } else if (['Bash', 'PowerShell'].includes(name) && typeof input?.command === 'string') {
    detail = {type: 'shell', command: input.command, cwd: str(input.cwd), output: text, exitCode: num(output?.exitCode ?? output?.exit_code)};
  } else if (['Grep', 'Glob', 'WebSearch'].includes(name)) {
    const query = str(name === 'WebSearch' ? input?.query : input?.pattern);
    if (query !== undefined) {
      const filePaths = Array.isArray(output?.filePaths) ? output.filePaths.filter(v => typeof v === 'string') : undefined;
      const webResults = Array.isArray(output?.results)
        ? output.results.filter(r => typeof r?.title === 'string' && typeof r?.url === 'string').map(({title, url}) => ({title, url}))
        : undefined;
      detail = {
        type: 'search', query, toolName: name === 'WebSearch' ? 'web_search' : name.toLowerCase(),
        content: text, filePaths, webResults, numFiles: num(output?.numFiles), numMatches: num(output?.numMatches),
        mode: ['content', 'files_with_matches', 'count'].includes(input.output_mode) ? input.output_mode : undefined,
      };
      if (typeof input.path === 'string') locations.push(input.path);
    }
  } else if (name === 'WebFetch' && typeof input?.url === 'string') {
    detail = {
      type: 'fetch', url: input.url, prompt: str(input.prompt), result: str(output?.result) ?? text,
      code: num(output?.code), codeText: str(output?.codeText), bytes: num(output?.bytes), durationMs: num(output?.durationMs),
    };
  } else if (name === 'ExitPlanMode') {
    const plan = str(input?.plan) ?? text;
    if (plan !== undefined) detail = {type: 'plan', text: plan};
  }
  if (!detail) return undefined;
  return {detail: Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== undefined)), locations};
}

export function toolDetailTransformer() {
  return {
    toolCall(call) {
      const built = buildToolDetail(call.name ?? call.input?._terminalChatTool ?? call.title, call.input, call.output, call.content);
      return built ? {...call, detail: built.detail, locations: [...new Set([...call.locations, ...built.locations])]} : call;
    },
  };
}
