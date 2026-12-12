// Shared page-level markup. Arguments are trusted HTML: escape dynamic values before passing them in.
export const pageHead = (title, sub = '', actions = '') =>
  `<div class="page-head"><div><h1>${title}</h1>${sub ? `<div class="mute">${sub}</div>` : ''}</div><span class="sp"></span>${actions}</div>`;
