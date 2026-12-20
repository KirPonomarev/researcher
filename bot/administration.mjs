import { menu } from './editor.mjs';
import { guestDays, stamp } from './visitors.mjs';

export const ownerMenu = [...menu,
  { command:'portfolio',description:'Имя бота и управление доступом' },
  { command:'stats',description:'Статистика гостей и баланс DeepSeek' },
  { command:'guests',description:'Гости, счётчики и отзыв доступа' },
  { command:'close',description:'Приостановить доступ и проверки всех гостей' },
  { command:'open',description:'Возобновить гостевой доступ' }
];
const key = (text, action) => ({ text, callback_data:'admin:' + action });
const status = { expired:'Срок истёк', active:'Активен', paused:'На паузе', revoked:'Доступ отозван' };

// Called only for a verified private message from the owner. Never look up
// guest workspaces here, including when displaying individual usage.
export async function administer(portfolio, action) {
  const { visitors:v, state, tg, username, url, expenses } = portfolio;
  const send = (text,buttons) => tg.send(state.get('owner'),text,buttons);
  const home = [key('Статистика','stats'),key('Гости','guests'),key('Доступ','portfolio')];
  const [cmd,arg] = action.split(/[:\s]+/);
  const number = /^\d{1,9}$/.test(arg) ? Number(arg) : 0;
  if (cmd === 'stats') {
    await send(v.stats() + '\n\n' + expenses.summary(),[home]);
  } else if (cmd === 'guests') {
    const rows = v.list(number);
    const buttons = rows.slice(0,8).map(row => [key('#' + row.id + ' ' + v.identity(row).label +
      ' · ' + row.total + ' · ' + status[v.status(row)], 'guest:' + row.id)]);
    const nav = [];
    if (number) nav.push(key('← Назад','guests:' + (number-1)));
    if (rows.length > 8) nav.push(key('Ещё →','guests:' + (number+1)));
    if (nav.length) buttons.push(nav);
    await send(rows.length ? 'Гости · число запросов · доступ\nВыберите гостя для подробностей.' : 'Гостей пока нет.',[...buttons,home]);
  } else if (cmd === 'guest' || cmd === 'revoke') {
    const row = v.byId(number);
    if (!row) await send('Выберите гостя в /guests.',[home]);
    else if (cmd === 'revoke') {
      const revoked = v.revoke(row.id);
      if (revoked) portfolio.interrupt(row.id);
      await send(revoked ? 'Доступ гостя #' + number + ' отозван. Повторный вход закрыт.' : 'Гость уже отключён.',[home]);
    } else {
      const buttons = [];
      if (['paused','active'].includes(v.status(row))) buttons.push([key('Отозвать доступ #' + number,'revoke:' + number)]);
      await send(['Гость #' + number + ' · ' + v.identity(row).label,status[v.status(row)],
        'Первый вход · ' + stamp(row.since), 'Срок до ' + stamp(row.until_ms),
        'Последний вход · ' + stamp(row.last_seen),'',...v.detail(number)].join('\n'),[...buttons,home]);
    }
  } else if (['portfolio','open','close'].includes(cmd)) {
    if (cmd !== 'portfolio') portfolio.setEnabled(cmd === 'open');
    await send([v.enabled ? 'Гостевой доступ открыт' : 'Гостевой доступ приостановлен','@'+username,url,'',
      `Любой человек может найти бота в Telegram и нажать «Начать». Доступ на ${guestDays} дней с первого входа.`,
      'Запросы гостей расходуют ваш баланс DeepSeek.',
      'Пауза останавливает гостевые проверки и выдачу результатов. Срок продолжает идти.'].join('\n'),
      [[v.enabled ? key('Приостановить доступ','close') : key('Открыть доступ','open')],home.slice(0,2)]);
  } else return false;
  return true;
}
