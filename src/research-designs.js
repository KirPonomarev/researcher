// Shared by the protocol editor, the local reviewer and the case importer.
export const designLabels = Object.freeze({
  definition: 'Определение', observation: 'Наблюдение',
  proxy: 'Косвенный показатель', mechanism: 'Причинный механизм',
  chronology: 'Косвенная датировка', priority: 'Первенство',
  interpretation: 'Интерпретация'
});

// A date estimate, an open-ended superlative and an attribution cannot
// become unconditional findings from the number of supporting passages.
export const designLimits = Object.freeze({
  chronology: 'Разделите дату образца и дату события. Проверьте шкалу времени, погрешность и зависимость повторных оценок.',
  priority: 'Уточните класс сравнения и охват поиска. Отсутствие более раннего примера в деле не устанавливает мировое первенство.',
  interpretation: 'Отделите наблюдаемые признаки от их толкования и проверьте альтернативные объяснения.'
});
