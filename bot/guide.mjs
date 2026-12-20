export const periods = [5,10,15,30];

// Keep service information outside the model. Match the entire question so
// a specific assignment following a greeting still goes through research.
export function asksAboutBot(query) {
  const words = query.toLowerCase().replace(/ё/g,'е').replace(/[,.!?…:—–\s]+/gu,' ').trim()
    .replace(/^(?:привет|здравствуй(?:те)?|бро|ресерчер) /u,'')
    .replace(/^(?:а |расскажи |скажи )/u,'').replace(/ пожалуйста$/u,'');
  return /^(?:что (?:ты )?(?:вообще |еще )?(?:умеешь|можешь)(?: делать)?|чем (?:ты )?можешь помочь)$/u.test(words)
    || /^(?:какие (?:у тебя|твои) (?:функции|возможности)|кто ты|о себе)$/u.test(words)
    || /^(?:у тебя (?:есть )?|есть (?:ли )?(?:у тебя )?)(?:доступ (?:к |в ))?интернету?$/u.test(words)
    || /^(?:(?:ты )?(?:можешь|умеешь) (?:ли )?(?:ты )?искать(?: информацию)?|ты ищешь) в интернете$/u.test(words);
}

export function capabilities(collector) {
  return [
    'Я Ресерчер. Ищу свежую информацию в интернете, нахожу первоисточники и сверяю факты. В сводке показываю ссылки и отмечаю, что пока не удалось подтвердить.',
    'Задайте вопрос текстом или голосом. Можно прислать фото' + (collector ? ' или PDF' : '') + ' с вопросом в подписи.',
    '«Чаще ли волки охотятся на больных животных? Найди исследования».',
    '/watch 15 запуск ракеты — проверять новости каждые 15 минут.\n/archive волки — найти сохранённые источники.\n/chat — обсудить вопрос без поиска в интернете.'
  ].join('\n\n');
}

const intro = `Ресерчер

Задайте вопрос текстом или голосом. Я найду источники, проверю факты и пришлю краткую сводку.

Добавьте вопрос в подпись к фото или PDF. Текст, голос, снимки и фрагменты документов обрабатывает DeepSeek. Не присылайте конфиденциальные данные.

/archive слова — найти материалы в своём архиве.

Любой ответ можно углубить — изучить тему подробнее, или оспорить — найти аргументы против.

Как это работает

DeepSeek расшифровывает голосовое сообщение. В глубоком поиске работают четыре ИИ-агента.

— Исследователь собирает факты.
— Критик ищет ошибки и противоречия.
— Методолог проверяет надёжность источников.
— Арбитр сопоставляет аргументы и делает вывод.

Каждую роль может выполнять отдельная нейросеть.

Следить — проверять обновления каждые 5, 10, 15 или 30 минут. Сообщу, если появятся новые факты.

Полный отчёт доступен в чате, PDF и TXT.`;

// Keep markup out of the message, including the variable guest notice.
export const welcomeEntities = ['Ресерчер','углубить','оспорить','Как это работает','Следить']
  .map(label => ({ type:'bold', offset:intro.indexOf(label), length:label.length }));

export function welcome(guest) {
  if (!guest) return intro;
  return intro + '\n\nДоступ до ' + guest.deadline + '. Владелец видит имя и статистику. Удалить историю — /forget.';
}

export const actions = {
  search:'Ищу источники.', check:'Проверяю факты.', chat:'Готовлю ответ без веб-поиска.',
  challenge:'Проверяю возражения.', deep:'Исследую тему.', auto:'Исследую тему.',
  research:'Исследую тему.', watch:'Слежу за темой.'
};

export function progress(number, spec) {
  const heading = 'Запрос № ' + number;
  const timing = spec.kind === 'watch' ? 'Интервал — ' + spec.interval / 60_000 + ' мин.' : 'Это займёт время.';
  const action = spec.photo?.pdf ? 'Читаю PDF.' : spec.photo && spec.kind !== 'chat' ? 'Проверяю снимок и ищу публикации.' : actions[spec.kind];
  return heading + '\n' + action + ' ' + timing;
}

export function intervalPicker(target = '') {
  const buttons = periods.map(n => ({ text:n + ' мин',callback_data:'period:' + n + target }));
  return {
    text:'Как часто проверять тему?\n\nПришлю только изменения. Поиск по теме расходует баланс DeepSeek. При слежении за одной ссылкой вызову модель только при изменении материалов. Остановить наблюдение можно в /watches.',
    buttons:[buttons.slice(0,2),buttons.slice(2)]
  };
}
