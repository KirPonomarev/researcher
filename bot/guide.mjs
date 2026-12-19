export const periods = [5,10,15,30];

export function welcome(guest) {
  return [
    'Ресерчер\nЗадайте вопрос текстом или голосом.\nНайду источники и сверю цитаты.',
    [
      '«Углубить» и «Оспорить»',
      'Исследователь ищет подтверждения.',
      'Критик ищет опровержения.',
      'Методолог оценивает источники.',
      'Арбитр взвешивает доводы и формулирует вывод.'
    ].join('\n'),
    'Одна модель DeepSeek, отдельный вызов API для каждой роли.',
    'Отчёт — в чате, PDF или TXT.\n«Следить» — раз в 5, 10, 15 или 30 минут. Пишу только при изменениях.',
    'DeepSeek получает текст и голос. Не отправляйте конфиденциальные данные.',
    guest ? 'Доступ до ' + guest.deadline + '. Владелец видит имя и статистику. Удалить историю — /forget.' : ''
  ].filter(Boolean).join('\n\n');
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
