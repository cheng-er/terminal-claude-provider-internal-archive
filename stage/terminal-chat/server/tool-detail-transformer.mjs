const string = value => typeof value === 'string' ? value : undefined;
const number = value => Number.isFinite(value) ? value : undefined;

function contentText(content) {
  if (!Array.isArray(content)) return string(content);
  const texts = content.flatMap(block => {
    const value = string(block?.content?.text ?? block?.text);
    return value === undefined ? [] : [value];
  });
  return texts.length ? texts.join('\n') : undefined;
}

export function buildToolDetail(toolName, input, output, content) {
  const name = string(toolName)?.match(/^\w+/)?.[0];
  const filePath = string(input?.file_path);
  const locations = filePath ? [filePath] : [];
  const text = string(output) ?? string(output?.content) ?? string(output?.stdout) ?? contentText(content);
  let detail;
  if (name === 'Read' && filePath) {
    detail = {type:'read', filePath, content:text, offset:number(input.offset), limit:number(input.limit)};
  } else if (['Edit', 'MultiEdit', 'Write'].includes(name) && filePath) {
    const diffs = Array.isArray(content) ? content.filter(block => block?.type === 'diff') : [];
    const unifiedDiff = string(output?.unifiedDiff) ?? string(output?.diff);
    if (name === 'Write') {
      detail = {type:'write', filePath, content:string(input.content) ?? text};
    } else if (name === 'MultiEdit' && Array.isArray(input.edits)) {
      const edits = input.edits.filter(edit => typeof edit?.old_string === 'string' && typeof edit?.new_string === 'string');
      detail = {type:'edit', filePath, unifiedDiff, oldString:edits.map(edit => edit.old_string).join('\n'),
        newString:edits.map(edit => edit.new_string).join('\n')};
    } else {
      detail = {type:'edit', filePath, unifiedDiff, oldString:string(input.old_string ?? diffs[0]?.oldText),
        newString:string(input.new_string ?? diffs[0]?.newText)};
    }
  } else if (['Bash', 'PowerShell'].includes(name) && typeof input?.command === 'string') {
    detail = {type:'shell', command:input.command, cwd:string(input.cwd), output:text,
      exitCode:number(output?.exitCode ?? output?.exit_code)};
  } else if (['Grep', 'Glob', 'WebSearch'].includes(name)) {
    const query = string(name === 'WebSearch' ? input?.query : input?.pattern);
    if (query !== undefined) {
      const filePaths = Array.isArray(output?.filePaths) ? output.filePaths.filter(value => typeof value === 'string') : undefined;
      const webResults = Array.isArray(output?.results) ? output.results.filter(result =>
        typeof result?.title === 'string' && typeof result?.url === 'string').map(({title, url}) => ({title, url})) : undefined;
      detail = {type:'search', query, toolName:name === 'WebSearch' ? 'web_search' : name.toLowerCase(),
        content:text, filePaths, webResults, numFiles:number(output?.numFiles), numMatches:number(output?.numMatches),
        mode:['content', 'files_with_matches', 'count'].includes(input.output_mode) ? input.output_mode : undefined};
      if (typeof input.path === 'string') locations.push(input.path);
    }
  } else if (name === 'WebFetch' && typeof input?.url === 'string') {
    detail = {type:'fetch', url:input.url, prompt:string(input.prompt), result:string(output?.result) ?? text,
      code:number(output?.code), codeText:string(output?.codeText), bytes:number(output?.bytes), durationMs:number(output?.durationMs)};
  } else if (name === 'ExitPlanMode') {
    const plan = string(input?.plan) ?? text;
    if (plan !== undefined) detail = {type:'plan', text:plan};
  }
  if (!detail) return undefined;
  return {detail:Object.fromEntries(Object.entries(detail).filter(([, value]) => value !== undefined)), locations};
}

export function toolDetailTransformer() {
  return {
    toolCall(call) {
      const built = buildToolDetail(call.name ?? call.input?._terminalChatTool ?? call.title, call.input, call.output, call.content);
      if (!built) return call;
      return {...call, detail:built.detail, locations:[...new Set([...call.locations, ...built.locations])]};
    },
  };
}
