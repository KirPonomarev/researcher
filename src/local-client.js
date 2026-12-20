import { demoCase } from './inquiry/cases.js';

export function apiURL(path) {
  const url = new URL('../api/' + path, import.meta.url);
  const workspace = new URLSearchParams(location.search).get('workspace');
  if (workspace) url.searchParams.set('workspace', workspace);
  return url;
}

export async function api(path, body) {
  const response = await fetch(apiURL(path), body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Локальная операция завершилась ошибкой.');
  return result;
}

export async function loadCorpus() {
  if (document.querySelector('meta[name="researcher-mode"]')?.content === 'local') {
    return api('workspace');
  }
  async function load(name) {
    const response = await fetch(new URL('../data/' + encodeURIComponent(name), import.meta.url));
    if (!response.ok) throw new Error('Не удалось загрузить демонстрационные материалы.');
    return response.json();
  }
  const catalog = await load('catalog.json');
  const key = demoCase(new URL(location.href), catalog);
  const entry = catalog.cases.find(item => item.key === key);
  const corpus = await load(entry.file);
  if ((corpus.study?.id ?? null) !== entry.studyId) throw new Error('Дело не совпадает с каталогом.');
  const caseOptions = catalog.cases.map(item => ({ id:item.key, title:item.label }));
  return { ...corpus, demoCase:key, caseOptions };
}

export function asBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const pieces = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(pieces.join(''));
}
