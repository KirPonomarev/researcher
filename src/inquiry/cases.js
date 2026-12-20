// Old public links open the original terminal archive. The portfolio landing
// page opens the scientific case. Pin the selection before changing hash.
export function demoCase(url) {
  const name = url.searchParams.get('case');
  if (name === 'terminal' || name === 'wolves') return name;
  return !url.hash || url.hash === '#ask' ? 'wolves' : 'terminal';
}

export function caseScope(corpus, workspaceId) {
  if (corpus.localWorkspace) return 'local:' + workspaceId;
  // Preserve the key used by the first browser-only demo.
  return corpus.demoCase === 'wolves' ? 'demo:wolves' : 'current';
}

export function scopedImports(records, scope) {
  return records.filter(item => (item.scope ?? 'current') === scope)
    .sort((a,b) => a.source.version - b.source.version);
}

export function importKey(scope, id) {
  return scope === 'current' ? id : [scope, id];
}
