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
  const url = new URL(location.href);
  const name = demoCase(url);
  url.searchParams.set('case', name);
  history.replaceState(null, '', url);
  const file = name === 'wolves' ? 'wolves.json' : 'demo.json';
  const demo = await fetch(new URL('../data/' + file, import.meta.url));
  if (!demo.ok) throw new Error('Не удалось загрузить демонстрационные материалы.');
  return { ...await demo.json(), demoCase:name };
}

export function asBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const pieces = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(pieces.join(''));
}
