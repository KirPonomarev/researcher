import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readFileSync, statSync, renameSync, writeFileSync } from 'node:fs';
import { sha } from '../research-core/storage/primitives.mjs';
import { BotState } from './state.mjs';
import { telegram, deepseek, ServiceError } from './transport.mjs';
import { Editor } from './editor.mjs';
import { run } from './poll.mjs';
import { Portfolio } from './portfolio.mjs';
import { roomForCache } from './archive.mjs';

process.umask(0o077);
const root = join(homedir(), 'researcher-bot');
const config = join(homedir(), '.config/researcher-bot');
const secrets = join(config,'credentials.json');
const file = join(root,'state/bot.sqlite');
const stop = new AbortController();
const fail = message => { throw new ServiceError('Запуск', message, true); };
for (const name of ['SIGINT','SIGTERM']) process.once(name, () => stop.abort());

function credentials(optional = false) {
  const info = statSync(secrets, { throwIfNoEntry:false });
  if (!info && optional) return;
  if (!info || (info.mode & 0o077) || info.uid !== process.getuid()) fail('Проверьте владельца и права 0600 файла ключей.');
  return JSON.parse(readFileSync(secrets, 'utf8'));
}

async function setup() {
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 1500) fail('Неверные данные.');
  }
  const [token, key, channel] = input.trim().split(/\r?\n/);
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token) || !key || !/^[\x21-\x7E]{12,}$/.test(key)) fail('Проверьте токен и ключ.');
  if (channel && (!/^-\d+$/.test(channel) || !Number.isSafeInteger(Number(channel)))) fail('Неверный номер канала.');
  const old = credentials(true);
  if (!old && statSync(file, { throwIfNoEntry:false })) fail('Найдена база без ключа. Восстановите файл ключей.');
  const tg = telegram(token);
  const me = await tg.me();
  if (!me?.is_bot || !/^[a-zA-Z0-9_]+$/.test(me.username) || (old && old.bot !== me.id)) fail('Проверьте аккаунт бота.');
  if ((await tg.webhook()).url) fail('У этого бота уже настроен webhook. Нужен отдельный бот.');
  if (!(await deepseek(key).balance()).is_available) fail('DeepSeek сообщает, что средств недостаточно.');
  const code = randomBytes(24).toString('hex');
  const cfg = { token, key, bot:me.id, channel:channel ? Number(channel) : null,
    dbKey:old?.dbKey ?? randomBytes(32).toString('hex'), pairingHash:sha(code) };
  const temp = secrets + '.' + randomBytes(6).toString('hex');
  writeFileSync(temp, JSON.stringify(cfg), { mode:0o600, flag:'wx' });
  renameSync(temp, secrets);
  const db = new BotState(file, Buffer.from(cfg.dbKey,'hex'));
  try {
    console.log(db.get('owner') ? 'Бот уже привязан к владельцу.' :
      'Откройте личную ссылку и нажмите Start. Не пересылайте ссылку.\nhttps://t.me/' + me.username + '?start=' + code);
  } finally { db.db.close(); }
}

async function main() {
  mkdirSync(config, { recursive:true, mode:0o700 });
  mkdirSync(join(root,'state'), { recursive:true, mode:0o700 });
  if (process.argv[2] === 'setup') return setup();
  const cfg = credentials();
  const state = new BotState(file, Buffer.from(cfg.dbKey,'hex'));
  try {
    const tg = telegram(cfg.token);
    const me = await tg.me();
    if (me.id !== cfg.bot || (await tg.webhook()).url) fail('Неверный бот или активный webhook.');
    const collector = statSync(new URL('../collector/guard',import.meta.url),{throwIfNoEntry:false})
      ? (await import('../collector/client.mjs')).collector : undefined;
    const editor = new Editor({ state, tg, ds:deepseek(cfg.key), collector,
      canCache:()=>roomForCache(join(root,'state')), pairingHash:cfg.pairingHash,
      channel:cfg.channel, ffmpeg:join(root,'bin/ffmpeg') });
    const portfolio = new Portfolio({ editor, directory:join(root,'state/guests'), username:me.username,
      guestTelegram:signal => telegram(cfg.token,fetch,signal) });
    console.log('Ресерчер · обработчик запущен');
    await run(portfolio, stop.signal);
  } finally { state.db.close(); }
}

main().catch(error => {
  console.error(error instanceof ServiceError ? error.message : 'Запуск прерван. Проверьте установку и файл настроек.');
  process.exitCode = 1;
});
