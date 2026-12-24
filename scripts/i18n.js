export const LOCALES = Object.freeze(['en', 'nl', 'es']);
export const SITE_ORIGIN = 'https://aardbol.dev';

const LANGUAGE_LABELS = { en: 'EN', nl: 'NL', es: 'ES' };

function assertLocale(locale) {
  if (!LOCALES.includes(locale)) {
    throw new Error(`Unknown locale: ${locale}`);
  }
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function localePath(locale, page, slug) {
  assertLocale(locale);
  const prefix = locale === 'en' ? '' : `/${locale}`;

  switch (page) {
    case 'home':
      return `${prefix}/`;
    case 'blog':
      return `${prefix}/blog/`;
    case 'post':
      if (!slug) {
        throw new Error('Post pages require a slug');
      }
      return `${prefix}/blog/posts/${slug}/`;
    default:
      throw new Error(`Unknown page: ${page}`);
  }
}

export function outputFile(locale, page, slug) {
  return `${localePath(locale, page, slug).replace(/^\//, '')}index.html`;
}

export function alternateLinks(page, slug) {
  const alternates = [
    ...LOCALES.map((locale) => [locale, localePath(locale, page, slug)]),
    ['x-default', localePath('en', page, slug)],
  ];
  return alternates
    .map(
      ([hreflang, path]) =>
        `  <link rel="alternate" hreflang="${hreflang}" href="${SITE_ORIGIN}${path}">`,
    )
    .join('\n');
}

export function renderLanguageSwitch(locale, page, slug, label = 'Language') {
  assertLocale(locale);
  const links = LOCALES.map((code) => {
    const attrs = [
      `href="${escapeAttr(localePath(code, page, slug))}"`,
      `data-lang="${code}"`,
    ];
    if (code === locale) {
      attrs.push('aria-current="page"', 'class="active"');
    }
    return `    <a ${attrs.join(' ')}>${LANGUAGE_LABELS[code]}</a>`;
  });
  return [
    `<nav class="lang-switch" aria-label="${escapeAttr(label)}">`,
    ...links,
    '</nav>',
  ].join('\n');
}

export function redirectScript() {
  return `(function(){
  if (location.pathname !== '/' && location.pathname !== '/index.html') return;
  var stored = '';
  try {
    stored = String(localStorage.getItem('lang') || '').toLowerCase();
  } catch (e) {}
  var target = '';
  if (stored.indexOf('nl') === 0) {
    target = '/nl/';
  } else if (stored.indexOf('es') === 0) {
    target = '/es/';
  } else if (stored.indexOf('en') === 0) {
    return;
  } else {
    var languages = [];
    if (navigator.languages && navigator.languages.length) {
      languages = navigator.languages;
    } else if (navigator.language) {
      languages = [navigator.language];
    }
    for (var i = 0; i < languages.length; i++) {
      var language = String(languages[i] || '').toLowerCase();
      if (language.indexOf('nl') === 0) {
        target = '/nl/';
        break;
      }
      if (language.indexOf('es') === 0) {
        target = '/es/';
        break;
      }
    }
  }
  if (!target) return;
  var suffix = location.search || '';
  if (location.hash && location.hash.indexOf('#/') === 0) {
    suffix += location.hash;
  }
  location.replace(target + suffix);
})();`;
}
