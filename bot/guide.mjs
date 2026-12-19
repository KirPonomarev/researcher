export const periods = [5,10,15,30];

const intro = `Ресерчер

Задайте вопрос текстом или голосом. Я найду источники, проверю факты и пришлю краткую сводку.

Любой ответ можно углубить — изучить тему подробнее, или оспорить — найти аргументы против.

Как это работает

DeepSeek расшифровывает голосовое сообщение. Дальше за дело берутся четыре ИИ-агента.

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
  return heading + '\n' + actions[spec.kind] + ' ' + timing;
}

export function intervalPicker(target = '') {
  const buttons = periods.map(n => ({ text:n + ' мин',callback_data:'period:' + n + target }));
  return {
    text:'Как часто проверять тему?\n\nПришлю только изменения. Каждая проверка расходует баланс DeepSeek. Остановить наблюдение можно в /watches.',
    buttons:[buttons.slice(0,2),buttons.slice(2)]
  };
}
