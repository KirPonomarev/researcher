#!/bin/bash
# This helper runs on the operator's Mac. Secrets go to the server only on
# stdin over SSH. No secret is included in command arguments or local files.
set -euo pipefail
set +x
umask 077
host=${1:-}
if [[ -z "$host" ]]; then read -r -p "SSH-псевдоним VPS: " host; fi
[[ "$host" =~ ^[[:alnum:]][[:alnum:]_.@-]*$ ]] || exit 1
ssh -nT -o BatchMode=yes -o ConnectTimeout=10 "$host" 'test -x "$HOME/researcher-bot/bin/node" && test -f "$HOME/researcher-bot/current/bot/main.mjs"' ||
  { echo "Не удалось открыть сервер или найти установленного бота."; exit 1; }
echo "Ресерчер · личный бот"
echo "Используйте новый токен BotFather. Не вводите токен семейного бота."
echo "Ввод скрыт. Ключи будут сохранены только на VPS."
read -r -s -p "Токен нового Telegram-бота: " token; echo
read -r -s -p "Отдельный API-ключ DeepSeek: " key; echo
read -r -p "ID доверенного канала (Enter — только личный чат): " channel
[[ -n "$token" && -n "$key" ]] || { echo "Настройка отменена."; exit 1; }
printf '%s\n%s\n%s\n' "$token" "$key" "$channel" |
  ssh -T -o BatchMode=yes "$host" 'set -e
    cd "$HOME/researcher-bot/current"
    "$HOME/researcher-bot/bin/node" bot/main.mjs setup
    systemctl --user enable researcher-bot.service
    systemctl --user restart researcher-bot.service
    systemctl --user is-active researcher-bot.service'
unset token key
echo "Готово. Для первой привязки откройте ссылку выше. Закройте это окно после подключения."
if [[ -t 0 ]]; then read -r -p "Нажмите Enter после подключения. " finished; fi
