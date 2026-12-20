// Old public links open the original terminal archive. The portfolio landing
// page opens the scientific case. Pin the selection before changing hash.
export function demoCase(url, catalog) {
  const name = url.searchParams.get('case');
  if (name) {
    if (catalog.cases.some(item => item.key === name)) return name;
    throw new Error('В каталоге нет такого дела. Откройте список исследований.');
  }
  return !url.hash || url.hash === '#ask' ? catalog.defaultCase : catalog.legacyCase;
}

export function caseURL(href, local, id) {
  const url = new URL(href);
  url.searchParams.delete(local ? 'case' : 'workspace');
  url.searchParams.set(local ? 'workspace' : 'case', id);
  url.hash = 'ask';
  return url;
}

export function caseScope(corpus, workspaceId) {
  if (corpus.localWorkspace) return 'local:' + workspaceId;
  // Preserve the key used by the first browser-only demo.
  return corpus.demoCase === 'terminal' ? 'current' : 'demo:' + corpus.demoCase;
}

export function scopedImports(records, scope) {
  return records.filter(item => (item.scope ?? 'current') === scope)
    .sort((a,b) => a.source.version - b.source.version);
}

export function importKey(scope, id) {
  return scope === 'current' ? id : [scope, id];
}
