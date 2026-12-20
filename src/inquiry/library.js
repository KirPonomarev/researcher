import { ResearchIndex } from '../engine.js';
import { StudyIndex } from '../study.js';
import { api } from '../local-client.js';

// The server owns local revisions. Static studies materialize the very same
// revision and lineage tables in the browser, without exposing write routes.
export function openIndex(sqlite, corpus) {
  const index = new ResearchIndex(sqlite, corpus);
  index.localWorkspace = Boolean(corpus.localWorkspace);
  index.demoCase = corpus.demoCase;
  index.study = corpus.study;
  if (corpus.study && !corpus.localWorkspace) {
    try {
      const study = new StudyIndex(index, corpus.study, corpus.claims, {
        sources:corpus.sources, links:corpus.sourceRelations
      });
      const claims = study.claims();
      index.claims = () => claims;
    } catch (error) {
      index.close();
      throw error;
    }
  }
  return index;
}

export async function connectPicker(picker, index, corpus, announce) {
  const local = index.localWorkspace;
  const id = local ? corpus.workspace?.id ?? index.study.id : corpus.demoCase;
  const current = { id, title:index.study?.title || index.case.title };
  const url = new URL(location.href);
  url.searchParams.set(local ? 'workspace' : 'case',id);
  history.replaceState(null, '', url);
  let entries = corpus.caseOptions ?? [];
  if (local) {
    try { entries = await api('workspaces'); }
    catch (error) { announce('Не удалось загрузить список дел. ' + error.message); }
  }
  if (!entries.some(entry => entry.id === id)) entries = [current, ...entries];
  picker.replaceChildren(...entries.map(entry => new Option(entry.title, entry.id)));
  picker.value = id;
  picker.disabled = entries.length < 2;
  index.otherCases = entries.filter(entry => entry.id !== id);
  return id;
}
