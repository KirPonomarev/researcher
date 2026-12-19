export async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'Локальная операция завершилась ошибкой.');
  return result;
}

export async function loadCorpus() {
  const response = await fetch(new URL('../api/workspace', import.meta.url));
  if (response.ok) return response.json();
  if (response.status !== 404) throw new Error('Локальное хранилище недоступно.');
  const demo = await fetch(new URL('../data/demo.json', import.meta.url));
  if (!demo.ok) throw new Error('Не удалось загрузить демонстрационные материалы.');
  return demo.json();
}

export function asBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const pieces = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    pieces.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(pieces.join(''));
}
