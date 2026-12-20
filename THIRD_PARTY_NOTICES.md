# Сторонние компоненты и материалы

Версии npm-пакетов и сведения об их лицензиях зафиксированы в [package-lock.json](package-lock.json). Ниже перечислены компоненты, которые используются при запуске или поставляются вместе с приложением. Условия исходных проектов сохраняются.

## Браузер и приложение для Mac

| Компонент | Назначение | Условия и расположение в поставке |
| --- | --- | --- |
| [SQLite WASM](https://github.com/sqlite/sqlite-wasm) 3.55.0-build1 | Полнотекстовый индекс браузера | Обвязка Apache-2.0, SQLite в общественном достоянии. См. `vendor/sqlite/LICENSE.md` |
| [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438 | Разбор PDF и постраничное чтение | Apache-2.0, `vendor/pdf-license.txt`. Отдельные уведомления для таблиц символов, шрифтов, цветовых профилей и декодеров сохранены в `vendor/cmaps`, `standard_fonts`, `iccs` и `wasm` |
| [Tesseract.js](https://github.com/naptha/tesseract.js) и [Tesseract.js Core](https://github.com/naptha/tesseract.js-core) 7.0.0 | Распознавание сканов | Apache-2.0, `vendor/ocr/LICENSE.md` и `vendor/ocr/core/LICENSE`. Уведомления для собранных скриптов находятся в `vendor/ocr/` |
| [Данные Tesseract](https://github.com/naptha/tessdata) | Русский и английский языки | Для пакетов `@tesseract.js-data/rus` и `@tesseract.js-data/eng` версии 1.0.0 заявлена MIT. В сборке используются модели `4.0.0_best_int`. См. также [проект исходных моделей](https://github.com/tesseract-ocr/tessdata_best) |

Пути `vendor/` указаны от корня статической сборки. В приложении Mac это `Contents/Resources/dist/`.

## Среда выполнения и инструменты

- [Node.js](https://nodejs.org/) 24.24.0 для Apple Silicon входит в приложение вместе с файлом `Contents/Resources/LICENSE`, включая условия компонентов среды выполнения.
- [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) 1.2.1 и двоичный модуль Darwin arm64 используются при локальном чтении PDF. Лицензия MIT находится в `Contents/Resources/node_modules/@napi-rs/canvas/LICENSE`. Серверный вариант PDF.js содержит собственный `LICENSE`.
- [pdfmake](https://github.com/bpampuch/pdfmake) 0.3.16 (MIT) и поставляемый с ним Roboto используются для PDF-отчётов Telegram. Бот запускается отдельно.
- [Playwright](https://github.com/microsoft/playwright) 1.66.1 (Apache-2.0) используется при проверке интерфейса. Chrome и FFmpeg устанавливаются отдельно.

## Содержание примеров

- Sarah R. Hoy, John A. Vucetich, Rolf O. Peterson, *The Role of Wolves in Regulating a Chronic Non-communicable Disease, Osteoarthritis, in Prey Populations*, 2022. [Оригинал в Frontiers](https://doi.org/10.3389/fevo.2022.819137) распространяется по [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). В деле сохранены издательский PDF и извлечённый постраничный текст. [Происхождение и извлечение текста](data/artifacts/README.md).
- В остальных научных записях приведены библиографические сведения, редакционные выписки и ссылки. [Источники по экологии](docs/wolf-study.md) · [Источники по археологии](docs/shigir-study.md).
- «Северный терминал» — учебный набор с вымышленными событиями и документами.

Этот перечень относится к перечисленным компонентам и материалам. Общая лицензия на собственный код Ресерчера в репозитории не указана.
