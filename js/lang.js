(() => {
  function onClick(event) {
    if (
      event.defaultPrevented ||
      (typeof event.button === 'number' && event.button !== 0) ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    const target = event.target;
    const link = target && typeof target.closest === 'function'
      ? target.closest('.lang-switch a[data-lang]')
      : null;
    if (!link) return;

    const lang = link.getAttribute('data-lang');
    if (!lang) return;

    try {
      localStorage.setItem('lang', lang);
    } catch {
      // Ignore storage errors and still navigate.
    }

    event.preventDefault();

    const url = new URL(link.href, location.href);
    let destination = url.pathname;
    if (location.search) destination += location.search;
    if (location.hash && location.hash.startsWith('#/')) destination += location.hash;
    location.assign(destination);
  }

  document.addEventListener('click', onClick);
})();
