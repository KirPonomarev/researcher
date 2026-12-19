// Editorial annotations for the synthetic case in data/demo.json. A distribution
// channel and a source of evidence are independent dimensions.
const issues = [
  [['web', 'release-v1', 'buyer', 'announced']],
  [['news', 'trade-bulletin', 'buyer', 'announced'], ['telegram', 'trade-bulletin', 'buyer', 'announced'],
    ['social', 'release-v1', 'buyer', 'announced']],
  [['web', 'release-v2', 'buyer', 'revised']],
  [['web', 'seller-letter', 'seller', 'disputed']],
  [['documents', 'closing-act', 'closing', 'signed', 2]],
  [['documents', 'registry-extract', 'closing', 'registered']],
  [['news', 'bulletin-correction', 'closing', 'corrected']]
];
export const channels = { web: 'Сайт', news: 'Агрегатор', telegram: 'Telegram', social: 'Соцсеть', documents: 'Документы' };
export const issueCount = issues.length;
const judgments = {
  announced: 'Покупатель объявил о сделке. Дата перехода доли пока не подтверждена.',
  revised: 'Покупатель изменил пресс-релиз. Подписание акта ещё впереди.',
  disputed: 'Продавец сообщил, что 6 марта доля всё ещё принадлежала ему.',
  signed: 'По акту 80% доли перешли «Меридиану» 12 марта, после второй подписи.',
  registered: 'Реестр указывает 12 марта как дату перехода доли. Запись внесена 16 марта на основании акта.',
  corrected: 'Бюллетень исправил дату перехода доли с 4 на 12 марта.'
};

export function bulletin(index, cursor) {
  return issues[cursor].map(([channel, id, root, fact, page = 1]) => {
    const source = index.source(id);
    const quote = source.pages[page - 1].text;
    return { channel, id, root, fact, page, quote, title: source.title, version: source.version,
      received: source.received, published: source.published, previous: source.previousId };
  });
}

// Preserve all appearances, but a redistribution of the same claim from the
// same root cannot add corroboration. A changed fact from the same root can.
export function updateWatch(previous, batch) {
  const history = [...(previous?.history ?? [])];
  const changes = [];
  for (const article of batch) {
    const duplicate = history.some(item => item.root === article.root && item.fact === article.fact);
    history.push({ ...article, duplicate });
    if (!duplicate) changes.push(article);
  }
  const last = changes.at(-1);
  const summary = last ? judgments[last.fact] : previous.summary;
  const result = { summary, history, roots: new Set(history.map(s => s.root)).size,
    duplicates: history.filter(s => s.duplicate).length };
  const reply = last && ['Северный терминал · ' + last.received, summary,
    previous && 'Ранее — ' + previous.summary, last.title + ' · с. ' + last.page].filter(Boolean).join('\n');
  return { result, reply, note: last ? 'Обновление · ' + last.received : 'Только повторы · уведомление пропущено' };
}
