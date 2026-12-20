// Only Telegram file IDs go into the encrypted job. Never persist the binary
// or a Telegram download URL. Attachments are retrieved only via Telegram.
export function photoOf(message) {
  const sizes = message?.photo;
  const file = Array.isArray(sizes) && sizes.length
    ? sizes.reduce((a,b) => a.width * a.height > b.width * b.height ? a : b)
    : message?.document;
  if (!file) return;
  if(file===message.document && (file.mime_type==='application/pdf' || /\.pdf$/i.test(file.file_name))) {
    if(!file.file_id || file.file_size>20*1024*1024) return {error:'Пришлите PDF до 20 МБ.'};
    return {file:file.file_id,pdf:true};
  }
  if (file === message.document && !/^image\/(?:jpeg|png|gif|webp)$/i.test(file.mime_type)
    && !/\.(?:jpe?g|png|gif|webp)$/i.test(file.file_name)) return;
  if (file.file_size > 20 * 1024 * 1024) return { error:'Фото больше 20 МБ. Пришлите уменьшенную копию.' };
  if (!file.file_id) return { error:'Не удалось получить фото. Пришлите снимок ещё раз.' };
  return { file:file.file_id };
}

// Keep this narrow. A question about a named photo, a description, a link
// or a request for instructions is a perfectly good text investigation.
export function missingPhoto(query) {
  const words = query.toLowerCase().replace(/[\s,.!?«»—–-]+/gu,' ').trim()
    .replace(/^(?:пожалуйста |можешь |помоги )+/u,'').replace(/ пожалуйста$/u,'');
  return /^(?:(?:найди|найти|покажи|установи|проверь|определи|где|кто|откуда) )?(?:(?:первоисточник|источник|происхождение|оригинал|автора?|сделал) )?(?:(?:этого|этой|это|этот|моего|моей) )?(?:фото|фотографи[яию]|сним(?:ок|ка)|изображени[ея]|кадра?|картинк[аиу])$/u.test(words)
    || /^(?:(?:find|check) )?(?:the )?(?:original )?(?:source|origin|author) of (?:this |the )?(?:image|photo|picture)$/.test(words);
}

export const needPhoto = 'Пришлите сам снимок в ответ на это сообщение или отправьте фото с вопросом в подписи. Без снимка я не могу сравнить публикации.';

export function photoStatus(visual) {
  if (!visual) return '';
  if (!visual.searched) return 'Поиск по описанию и надписям. Поиск по самому снимку не выполнен.';
  if (!visual.matches.length) return 'Поиск по снимку не дал ссылок для сравнения.';
  return 'Поиск по снимку · страниц для сравнения — ' + visual.matches.length;
}
