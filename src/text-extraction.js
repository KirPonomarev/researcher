export const maxExtractedText = 750_000;

export function decodeTextPages(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\0/g, '');
  } catch {
    throw new Error('Сохраните текстовый файл в кодировке UTF-8.');
  }
  if (text.length > maxExtractedText) throw new Error('В источнике слишком много текста.');
  const sections = text.replace(/\r\n?/g, '\n').split('\f').filter(part => part.trim());
  const pages = [];
  for (const section of sections) {
    const segments = section.split(/\n\s*\n/).flatMap(paragraph => paragraph.match(/[\s\S]{1,4000}/gu) ?? []);
    let buffer = '';
    for (const segment of segments) {
      if (buffer.length + segment.length > 4500) {
        pages.push(buffer.trim());
        buffer = '';
      }
      buffer += (buffer ? '\n\n' : '') + segment;
    }
    if (buffer.trim()) pages.push(buffer.trim());
  }
  return pages.map((page, i) => ({ label: 'Фрагмент ' + (i + 1), text: page }));
}
