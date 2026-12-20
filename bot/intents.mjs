import { requestedFile, requestedPage } from './reading.mjs';
import { evidenceIndex } from './research.mjs';
import { periods } from './guide.mjs';

// Only parse a user's message or its own transcript. Neither retrieved text
// nor model output can start a subscription, export a file or select a chat.
const strip = text => text.trim().replace(/\s+/gu,' ').replace(/[.!?…]+$/u,'')
  .replace(/^(?:(?:ресерчер|бро|пожалуйста|давай|теперь|а теперь|можешь|можно|а можешь)[, ]+)+/iu,'')
  .replace(/,? пожалуйста$/iu,'').trim();

function tracking(text) {
  const start = text.match(/^(?:следи|продолжай следить|наблюдай|отслеживай|мониторь|включи (?:мониторинг|наблюдение)|поставь на (?:мониторинг|отслеживание)|проверяй)(?:\s+(.+))?$/iu);
  if (!start) return;
  const cadence = /(?:^|[\s,])(?:раз в|каждые|через) (\d+|пять|десять|пятнадцать|тридцать) мин(?:ут[ыу]?)?(?=$|[\s,])/iu;
  let topic = start[1] ?? '';
  const match = cadence.exec(topic);
  if (/^проверяй/iu.test(text) && !match) return;
  const numbers = {пять:5,десять:10,пятнадцать:15,тридцать:30};
  const minutes = match && (numbers[match[1].toLowerCase()] ?? Number(match[1]));
  if (match && (!periods.includes(minutes) || /(?:^|[\s,])через /iu.test(match[0]) || cadence.test(topic.replace(cadence,' ')))) {
    return {action:'info',text:'Для регулярной проверки выберите интервал 5, 10, 15 или 30 минут.'};
  }
  topic = topic.replace(cadence,' ').trim().replace(/^,?\s*(?:за |по теме )?/iu,'').replace(/,$/u,'').trim();
  if (/^(?:этим|ней|ним|темой|новостью|этой (?:темой|новостью|историей|публикацией|ссылкой)|этот (?:запрос|сюжет)|обновлениями|дальше)$/iu.test(topic)) topic='';
  return {action:'watch',topic,minutes:minutes || undefined};
}

export function intentOf(input, current=0) {
  const text = strip(input);
  const file = requestedFile(text);
  if (file) return {action:'file',file};
  const page = requestedPage(text,current);
  if (page !== undefined) return {action:'page',page};
  const archive = /^(?:найди|поищи|посмотри|покажи|поиск) в (?:мо[её]м |нашем |сво[её]м )?архиве(?: источников)?[\s:]+(.+)$/iu.exec(text);
  if (archive) return {action:'archive',query:archive[1]};
  if (/^(?:покажи |открой )?(?:мою |моя )?истори[яю](?: запросов| исследований| отч[её]тов)?$/iu.test(text)) return {action:'history'};
  if (/^(?:(?:покажи )?(?:мои |активные )?(?:подписки|наблюдения)|за чем ты следишь)$/iu.test(text)) return {action:'watches'};
  const stop = /^(?:останови|отключи|отмени) (?:наблюдение|мониторинг|запрос|подписку) (?:номер |№ ?)?(\d+)$/iu.exec(text);
  if (stop) return {action:'stop',number:stop[1]};
  if (/^(?:(?:откуда |из каких источников )(?:это|эти данные|информация)|(?:покажи |дай |пришли |открой )?(?:все |мне )?(?:источники|первоисточники|ссылки|цитаты|ссылки на источники)(?: (?:к|по) (?:отч[её]ту|этой теме))?)$/iu.test(text)) return {action:'sources'};
  if (/^(?:как (?:именно )?(?:ты )?(?:это )?(?:проверил|проверял|исследовал)(?: это| факты)?|покажи (?:ход проверки|ход исследования|методологию|как ты проверял)|какие инструменты ты использовал)$/iu.test(text)) return {action:'trace'};
  if (/^(?:что дальше|что (?:ты )?можешь (?:с этим сделать|сделать дальше|запустить дальше)|как продолжить(?: исследование)?)$/iu.test(text)) return {action:'next'};
  if (/^(?:углуби(?:ть)?|копни глубже|исследуй глубже|продолжи|расширь)(?: (?:это |этот )?(?:анализ|тему|разбор|исследование|отч[её]т))?$/iu.test(text)) return {action:'deep'};
  if (/^(?:оспорь|оспорить|опровергни|попробуй опровергнуть|найди (?:контраргументы|опровержения|аргументы против))(?: (?:(?:этот|эту|твой|свой|свою|последний|предыдущий) )?(?:это|тезис|ответ|вывод|выводы|гипотезу))?$/iu.test(text)) return {action:'challenge'};
  if (/^(?:проверь|поищи|найди|покажи|добавь) (?:ещ[её] )?(?:научные (?:статьи|источники|работы|исследования)|исследования|по научным (?:источникам|статьям|базам)|по науке)(?: по (?:этой теме|этому вопросу|этому поводу|теме))?$/iu.test(text)) return {action:'science'};
  if (/^следить$/iu.test(text)) return {action:'watch'};
  if (!/(?:^|[\s,])(?:можешь|можно|умеешь|умеете|сможешь)\s/iu.test(input)) return tracking(text);
}

// Only an explicit export instruction from the current user can enqueue a file.
export function withExport(input) {
  const suffix=/(?:\s+и\s+|[.!?,;]\s*)(?:сразу\s+)?((?:пришли|отправь|сделай|скинь|собери|подготовь|выгрузи|дай|сохрани|экспортируй) [^.!?;\n]+)[.!?…]*$/iu.exec(input.trim());
  const format=suffix && requestedFile(suffix[1]);
  return format && suffix.index>0 ? {query:input.trim().slice(0,suffix.index).trim().replace(/,$/u,''),format} : {query:input};
}

export function refersToReport(query) {
  return /(?:^|[\s,])(?:по этому (?:вопросу|поводу|отч[её]ту)|по этой теме|об этом|этот вывод|эту гипотезу|из этой сводки|в этом отч[её]те|с этим|из этого|эти данные|в предыдущем ответе)(?:[.!?,\s]|$)/iu.test(query)
    || /^(?:а )?(?:теперь )?(?:(?:сократи|перепиши|объясни|переведи|разбери) (?:это|его|их|короче|проще|подробнее|на |в виде |сводку|вывод)|а есть ли возражения|что с выборкой|почему ты так)/iu.test(query);
}

// Always use the actual saved revision for provenance, never a new model reply.
export function reportDetails(report, action, number) {
  const {citations,findings}=evidenceIndex(report.claims);
  const lines=['№ '+number+' · '+report.question.slice(0,160)];
  if(action==='next') {
    if(report.gaps?.[0]) lines.push('Открытый вопрос · '+report.gaps[0].slice(0,280));
    lines.push('«Углуби» — повторить поиск и проверить пробелы.',
      '«Найди научные статьи» — проверить тему по исследованиям.',
      '«Оспорь вывод» — поискать контраргументы.',
      '«Следи каждые 15 минут» — сообщать о новых фактах.',
      '«Пришли PDF» — получить этот отчёт.');
  } else if(report.chat) lines.push('Это был диалог без веб-проверки. Напишите «Углуби», чтобы проверить тему по источникам.');
  else if(action==='sources') {
    if(!citations.size) lines.push('В этой версии нет подтверждённых цитат.');
    for (const [url,source] of citations) {
      const quote=findings.find(row=>row.number===source.number).quote;
      const block='['+source.number+'] '+source.label+'\n«'+quote.slice(0,320)+(quote.length>320?'…':'')+'»\n'+
        (source.upload?'Присланный файл · SHA-256 '+url.slice(11):url);
      if(lines.join('\n\n').length+block.length>3650) {
        lines.push('Все цитаты и ссылки есть в полном отчёте. Напишите «Пришли TXT».'); break;
      }
      lines.push(block);
    }
  } else {
    const trace=report.discovery;
    lines.push('Поисковых запросов — '+(report.queries?.length??0)+'. Источников с цитатами — '+citations.size+'.');
    if(trace?.sources) {
      const via=[...new Set(trace.sources.map(d=>d.via).filter(Boolean))];
      if(trace.requested?.length) lines.push('Задание сборщику · '+trace.requested.join(', '));
      lines.push('Изучено текстов — '+trace.sources.length+'. Исключено повторов — '+trace.duplicates+'. Возможных перепечаток — '+(trace.similar?.length??0)+'.');
      if(via.length) lines.push('Откуда получены тексты · '+via.join(', '));
      if(trace.sources.some(d=>d.truncated)) lines.push('Длинные материалы прочитаны выборочно.');
    }
    if(trace?.unavailable) lines.push('Дополнительный обход сайтов был недоступен.');
    if(report.reviews?.skeptic) lines.push('Исследователь, критик и методолог проверили материалы параллельно. Арбитр сопоставил их аргументы.');
    if(findings.length) lines.push('Сверено цитат — '+findings.length+'.');
    if(report.gaps?.[0]) lines.push('Осталось проверить · '+report.gaps[0].slice(0,320));
  }
  return lines.join('\n\n');
}
