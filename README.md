# Ресерчер

**Проверка фактов для журналистов и редакторов.** Задайте вопрос, откройте фрагмент первоисточника и посмотрите, останутся ли основания для вывода, если убрать одну работу вместе со всеми её пересказами.

[![Проверки](https://github.com/KirPonomarev/researcher/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/KirPonomarev/researcher/actions/workflows/pages.yml?query=branch%3Amain) [Версия 0.8.0](https://github.com/KirPonomarev/researcher/releases/tag/v0.8.0) · [English](docs/README.en.md)

[**Открыть демо**](https://kirponomarev.github.io/researcher/?case=shigir#ask/world-record) · [**Скачать для Mac**](https://github.com/KirPonomarev/researcher/releases/download/v0.8.0/Researcher-0.8.0-mac-arm64.zip) · [SHA-256](https://github.com/KirPonomarev/researcher/releases/download/v0.8.0/Researcher-0.8.0-mac-arm64.zip.sha256) · [Ответы с источниками](reports/answers.md) · [Из исходников](#запуск)

## Можно ли назвать Шигирского идола древнейшей скульптурой мира?

| Вопрос редактора | Что можно написать |
| --- | --- |
| [Это самая старая скульптура в мире?](https://kirponomarev.github.io/researcher/?case=shigir#ask/world-record) | **Опровергнуто.** В [Музее Ульма](https://museumulm.de/en/collections/archaeology/) хранится Человеколев из бивня мамонта возрастом около 40 тысяч лет. |
| [Это самая старая **деревянная** скульптура в мире?](https://kirponomarev.github.io/researcher/?case=shigir#ask/wood-record) | **Ограниченные основания.** [Тербергер и соавторы](https://doi.org/10.1016/j.quaint.2020.10.025) говорят только о **монументальных** деревянных скульптурах. |

[![Шигирский идол. Ответ, оговорка о масштабе и четыре источника в браузерной версии](docs/demo-shigir.png)](https://kirponomarev.github.io/researcher/?case=shigir#ask/wood-record)

> Тербергер и соавторы называют Шигирского идола древнейшей известной монументальной деревянной скульптурой.

Такую формулировку можно обосновать [по материалам дела](docs/shigir-study.md).

## Три дела для знакомства

| Дело | Что проверить за минуту |
| --- | --- |
| [Археология · Шигирский идол](docs/shigir-study.md) | Откройте [вопрос о возрасте](https://kirponomarev.github.io/researcher/?case=shigir#ask/carving-date) и выберите **Устойчивость**. Пять из шести фрагментов зависят от одной серии измерений. Посмотрите, что останется без неё. |
| [Экология · Волк и лось](docs/wolf-study.md) | Сравните выводы о [выборе добычи](https://kirponomarev.github.io/researcher/?case=wolves#ask/wolf-selection) и [здоровье всей популяции](https://kirponomarev.github.io/researcher/?case=wolves#ask/herd-health). Проверьте рисунок 3 на страницах 4–5 [издательского PDF](data/artifacts/hoy-2022.pdf). |
| [Учебный архив · Северный терминал](https://kirponomarev.github.io/researcher/?case=terminal#search) | Найдите две версии сообщения о вымышленной сделке. Выберите дату и соберите досье по документам, доступным к этому дню. |

## Запуск

**В браузере** можно [открыть все три дела](https://kirponomarev.github.io/researcher/) без установки и регистрации.

**Для Mac** с Apple Silicon и macOS 14+ скачайте [ZIP, 65 МиБ](https://github.com/KirPonomarev/researcher/releases/download/v0.8.0/Researcher-0.8.0-mac-arm64.zip) и [контрольную сумму](https://github.com/KirPonomarev/researcher/releases/download/v0.8.0/Researcher-0.8.0-mac-arm64.zip.sha256). Внутри уже есть Node.js. Подпись локальная, нотариального заверения Apple нет. Gatekeeper может заблокировать запуск. [Проверка и установка](docs/guide.md#приложение-для-mac).

Для **запуска из исходников** понадобятся Node.js 22.13+ и npm. Для локальных примеров ключи не требуются.

```sh
git clone https://github.com/KirPonomarev/researcher.git
cd researcher
npm ci --ignore-scripts
npm run research
```

Откройте [локальное приложение](http://127.0.0.1:4182/). Выберите готовое дело или нажмите **Новое дело** и добавьте свои документы. У каждого исследования отдельная база с оригиналами, версиями тезисов и журналом.

| Вариант | Как открыть | Где хранятся данные |
| --- | --- | --- |
| Демо в браузере | `npm start` → [общий вопрос](http://127.0.0.1:4173/?case=shigir#ask/world-record) · [вопрос о дереве](http://127.0.0.1:4173/?case=shigir#ask/wood-record) | В профиле браузера |
| Локальная лаборатория | `npm run research` → [исследования](http://127.0.0.1:4182/) | В `.researcher/` |
| Mac, Apple Silicon | [Выпуск 0.8.0](https://github.com/KirPonomarev/researcher/releases/tag/v0.8.0) | В `~/Library/Application Support/Researcher` |

Поиск по архиву и проверка встроенных тезисов работают локально. Когда вопрос не соответствует тезису, приложение показывает совпадения в документах без готового вердикта. Внешний поиск и [Telegram](docs/telegram.md) требуют отдельного подключения. Итоговую оценку утверждает редактор.

## Как проверить результат

```sh
npm run check:report
```

Команда собирает демо и проверяет [9 контрольных вопросов](examples/questions.json). Для шести из них есть [готовые ответы с источниками](reports/answers.md), для остальных трёх проверяется поиск без вердикта. Во временных базах лаборатория проверяет **12 тезисов** с **42 привязками к фрагментам** и воспроизводит оба запуска по журналу. [Машинный отчёт](reports/verification.json) содержит результаты и SHA-256 данных каждого дела.

Для полной проверки выполните `npm run verify`. Понадобятся Chrome и FFmpeg. [Состав проверок и границы выводов](docs/quality.md).

## Документация

| Задача | Материалы |
| --- | --- |
| Показать приложение | [За две минуты](docs/case-study.md) · [Руководство](docs/guide.md) · [Пульт журналиста](docs/newsroom.md) |
| Разобраться в коде | [Архитектура](docs/architecture.md) · [Локальный API](docs/local-runtime.md) · [Протокол исследования](docs/research-engine.md) |
| Добавить исследование | [Формат дела](docs/architecture.md#добавление-публичного-исследования) · [Порядок изменений](CONTRIBUTING.md) |
| Проверить поставку | [Сборка и выпуск](docs/release.md) · [История версий](CHANGELOG.md) · [Источники и лицензии компонентов](THIRD_PARTY_NOTICES.md) |

Автор — [Кирилл Пономарев](https://github.com/KirPonomarev).
