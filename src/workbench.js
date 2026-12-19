const paths = {
  attach:'M19 11 10 20a5 5 0 0 1-7-7L13 3a3.5 3.5 0 0 1 5 5L8.5 17.5a2 2 0 0 1-3-3L14 6',
  enter:'M20 5v8H4m5-5-5 5 5 5',
  reply:'M5 19 19 5M5 5h14v14',
  challenge:'M4 5h16v12h-9l-5 4v-4H4zM12 8v3m0 3v.1',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  plus:'M5 12h14M12 5v14', close:'M5 5l14 14m0-14L5 19',
  bookmark:'M6 3h12v18l-6-4-6 4Z',
  upRight:'M5 19 19 5M6 5h13v13', chevron:'m5 9 7 7 7-7',
  list:'M3 5h18M3 10h14M3 15h18M3 20h10',
  book:'M12 6C9 4 5 4 2 4v15c3 0 7 0 10 2 3-2 7-2 10-2V4c-3 0-7 0-10 2v15',
  grid:'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  menu:'M3 6h18M3 12h18M3 18h18',
  file:'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  archive:'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  pulse:'M2 12h5l3-9 4 18 3-9h5', play:'M7 4v16l13-8Z',
  lab:'M9 3h6m-5 0v7L4 19q-1 2 1 2h14q2 0 1-2l-6-9V3M7 15h10',
  link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  copy:'M8 8h12v13H8zM15 5V3H4v13h1',
  people:'M15 21a7 7 0 0 0-14 0m11-14a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm4-4a4 4 0 0 1 0 8m1 3a7 7 0 0 1 6 7',
  evidence:'M5 3h14v18H5zM9 9l2 2 4-5M9 15h6m-6 3h4',
  help:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9.5 9a2.5 2.5 0 1 1 4 2c-1 .7-1.5 1-1.5 2.5m0 3v.1',
 sun:'M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM12 2v2M12 20v2M2 12h2M20 12h2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42',
 moon:'M20.9 13A9 9 0 0 1 11 3.1a9 9 0 1 0 9.9 9.9Z',
 journal:'M6 4h12a2 2 0 012 2v13a2 2 0 01-2 2H6a2 2 0 01-2-2V6a2 2 0 012-2M9 4v17m3-12h5m-5 4h3',
 panel:'M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2M10 4v16',
 send:'M21 3 3 10.5l8 2.5 2.5 8L21 3Zm0 0L11 13',
 filter:'M3 6h12m4 0h2M3 12h3m4 0h11M3 18h10m4 0h4M19 6a2 2 0 11-4 0 2 2 0 014 0M10 12a2 2 0 11-4 0 2 2 0 014 0M17 18a2 2 0 11-4 0 2 2 0 014 0',
 projects:'M12 3 2 8l10 5 10-5-10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5',
 edit:'M5 15 16 4a2.8 2.8 0 014 4L9 19l-6 2 2-6Zm9-9 4 4M5 15l4 4',
 check:'m4 12 5 5L20 6',
 arrow:'M4 12h16m-6-6 6 6-6 6',
 folder:'M3 7a2 2 0 012-2h5l2 2h7a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V7Zm0 4h18',
 clock:'M12 3a9 9 0 100 18 9 9 0 000-18ZM12 7v5l3 2',
};

export function icon(name) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}

export function preference(key, value) {
  try {
    if (value === undefined) return localStorage.getItem('researcher.ui.' + key);
    localStorage.setItem('researcher.ui.' + key, value);
    return true;
  } catch { /* A private session can still use the controls. */ }
}

export function setupTheme() {
  const scheme = matchMedia('(prefers-color-scheme: dark)');
  const buttons = document.querySelectorAll('button[data-theme]');
  let choice = preference('theme');
  function paint() {
    const dark = choice === 'dark' || (choice !== 'light' && scheme.matches);
    const theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#242421' : '#fdfdfc');
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset.theme === theme));
      if (!button.childElementCount) button.innerHTML = icon(button.dataset.theme === 'dark' ? 'moon' : 'sun');
    }
  }
  buttons.forEach(button => button.addEventListener('click', () => {
    choice = button.dataset.theme;
    preference('theme', choice);
    paint();
  }));
  addEventListener('storage', event => {
    if (!event.key || event.key === 'researcher.ui.theme') { choice = preference('theme'); paint(); }
  });
  scheme.addEventListener('change', paint);
  paint();
}
