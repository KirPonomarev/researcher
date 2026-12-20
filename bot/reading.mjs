import { formatReport } from './research.mjs';
import { photoStatus } from './photos.mjs';

const button = (text,callback_data) => ({ text, callback_data });
const limit = 3200; // Leave room for headings and keep each page readable on mobile.

// Keep every character, including paragraph breaks. Prefer complete paragraphs,
// then lines and words. Hard-wrap only a token too large for a whole page.
export function pages(text) {
  const result = [];
  let start = 0;
  while (text.length - start > limit) {
    const chunk = text.slice(start,start+limit);
    let at = 0;
    for (const sep of ['\n\n','\n',' ']) {
      const end = chunk.lastIndexOf(sep);
      if (end > limit / 2) { at = end + sep.length; break; }
    }
    if (!at) at = /[\uD800-\uDBFF]$/.test(chunk) ? limit-1 : limit;
    result.push(chunk.slice(0,at));
    start += at;
  }
  result.push(text.slice(start));
  return result;
}

function brief(text, max) {
  const value = text.trim();
  if (value.length <= max) return value;
  const cut = value.slice(0,max-1);
  const end = Math.max(...['. ', '! ', '? ', '.\n'].map(s => cut.lastIndexOf(s)));
  if (end > max / 3) return cut.slice(0,end+1) + ' …';
  const space = cut.lastIndexOf(' ');
  return cut.slice(0,space > max/2 ? space : cut.length).replace(/[\uD800-\uDBFF]$/,'') + '…';
}

export function summary(report) {
  if (report.chat) return 'Диалог без веб-проверки\n\n' + brief(report.summary,850);
  const count = new Set(report.claims.map(c => c.url)).size;
  const parts = [brief(report.question,150)];
  if (report.changed && report.delta) parts.push('Что изменилось\n' + brief(report.delta,240));
  parts.push(brief(report.summary,620));
  if (report.visual) parts.push(photoStatus(report.visual));
  if (report.suggestWatch) parts.push('Наблюдение не включено. Нажмите «Следить» и выберите интервал.');
  if (report.gaps.length && !report.summary.includes(report.gaps[0])) parts.push('Осталось выяснить · ' + brief(report.gaps[0],185));
  if (count) parts.push('Источников · ' + count);
  return parts.join('\n\n');
}

// Page zero is always the compact view. All other pages use the same immutable
// report revision, even if a watch has since published newer observations.
export function reading(report, { id, version, list, watching, page = 0, number }) {
  const key = id + ':' + version;
  const read = (label,n) => button(label,'read:' + key + ':' + n);
  const buttons = [];
  const stop = button('Остановить','cancel:' + key);
  let text;
  const watch = watching ? stop : button('Следить','watch:' + key);
  if (page === 0) {
    text = summary(report);
    buttons.push([button('Углубить','deep:' + key),button('Оспорить','challenge:' + key)],
      [read('Полный отчёт',1),watch]);
  } else {
    const parts = pages(formatReport(report,true,{ inline:true }));
    if (!Number.isInteger(page) || page < 1 || page > parts.length) return;
    const label = parts.length > 1 ? ' · ' + page + ' из ' + parts.length : '';
    text = 'Подробно' + label + '\n\n' + parts[page-1].trim();
    const arrows = [];
    if (page > 1) arrows.push(read('← Назад',page-1));
    if (page < parts.length) arrows.push(read('Дальше →',page+1));
    if (arrows.length) buttons.push(arrows);
    buttons.push([button('Скачать PDF','pdf:' + key),button('Скачать TXT','txt:' + key)],
      [read('Свернуть',0)]);
  }
  if (list) buttons.push([button(list === 'watches' ? 'К наблюдениям' : 'К истории','back:' + list)]);
  return { text:number ? '№ ' + number + ' · ' + text : text, buttons };
}

const normalize = input => input.toLowerCase().trim().replace(/[.!?…]+$/u,'').replace(/\s+/gu,' ');

// Only exact commands in replies to a report should bypass research.
export function requestedFile(input) {
  const words = normalize(input).replace(/,? пожалуйста$/u,'');
  const match = /^(?:(?:пришли|отправь|скачай|скачать|дай|сделай|собери|подготовь|выгрузи|скинь|сохрани|экспортируй) )?(?:мне )?(?:это |(?:этот |полный |последний )?отч[её]т )?(?:в (?:формате )?)?(pdf|пдф|пдф-файл|пи ди эф|пэ дэ эф|txt|тхт|текстовом формате)(?: файл)?$/u.exec(words);
  if (match) return ['txt','тхт','текстовом формате'].includes(match[1]) ? 'txt' : 'pdf';
}

export function requestedPage(input, current = 0) {
  const words = normalize(input);
  if (/^(?:(?:покажи|открой) )?(?:подробнее|подробно|полный отч[её]т)$|^разверни( отч[её]т)?$/u.test(words)) return 1;
  if (/^(?:кратко|сверни( отч[её]т)?|покажи сводку|краткая сводка)$/u.test(words)) return 0;
  if (words === 'дальше' || words === 'следующая страница') return current+1;
  if (words === 'назад' || words === 'предыдущая страница') return Math.max(0,current-1);
}
