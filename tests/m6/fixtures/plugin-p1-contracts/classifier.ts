export function classifyError(input:unknown):'TYPE'|'PROBE_FAILED' {
  try { return input instanceof TypeError?'TYPE':'PROBE_FAILED'; }
  catch { return 'PROBE_FAILED'; }
}
