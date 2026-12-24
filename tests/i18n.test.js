import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  LOCALES,
  SITE_ORIGIN,
  localePath,
  outputFile,
  alternateLinks,
  renderLanguageSwitch,
  redirectScript,
} from '../scripts/i18n.js';

function runRedirect({
  pathname = '/',
  search = '',
  hash = '',
  stored,
  languages,
  language,
} = {}) {
  const replaced = [];
  const storage = stored === undefined ? {} : { lang: stored };
  const location = {
    pathname,
    search,
    hash,
    replace(url) {
      replaced.push(url);
    },
  };
  const navigator = {};
  if (languages !== undefined) navigator.languages = languages;
  if (language !== undefined) navigator.language = language;
  const sandbox = {
    localStorage: {
      getItem(key) {
        return Object.prototype.hasOwnProperty.call(storage, key)
          ? storage[key]
          : null;
      },
    },
    navigator,
    location,
  };
  vm.runInNewContext(redirectScript(), sandbox);
  return replaced;
}

test('exports locale constants', () => {
  assert.deepEqual([...LOCALES], ['en', 'nl', 'es']);
  assert.equal(SITE_ORIGIN, 'https://aardbol.dev');
});

test('localePath builds locale-prefixed paths', () => {
  assert.equal(localePath('en', 'home'), '/');
  assert.equal(localePath('nl', 'home'), '/nl/');
  assert.equal(localePath('es', 'home'), '/es/');
  assert.equal(localePath('en', 'blog'), '/blog/');
  assert.equal(localePath('nl', 'blog'), '/nl/blog/');
  assert.equal(localePath('es', 'blog'), '/es/blog/');
  assert.equal(
    localePath('en', 'post', 'systemd-creds-tpm-secure-boot'),
    '/blog/posts/systemd-creds-tpm-secure-boot/',
  );
  assert.equal(
    localePath('nl', 'post', 'systemd-creds-tpm-secure-boot'),
    '/nl/blog/posts/systemd-creds-tpm-secure-boot/',
  );
  assert.equal(
    localePath('es', 'post', 'systemd-creds-tpm-secure-boot'),
    '/es/blog/posts/systemd-creds-tpm-secure-boot/',
  );
});

test('localePath rejects unknown locales and pages', () => {
  assert.throws(() => localePath('fr', 'home'));
  assert.throws(() => localePath('en', 'unknown'));
  assert.throws(() => localePath('en', 'post'));
});

test('outputFile builds output paths for all locales', () => {
  assert.equal(outputFile('en', 'home'), 'index.html');
  assert.equal(outputFile('nl', 'home'), 'nl/index.html');
  assert.equal(outputFile('es', 'home'), 'es/index.html');

  assert.equal(outputFile('en', 'blog'), 'blog/index.html');
  assert.equal(outputFile('nl', 'blog'), 'nl/blog/index.html');
  assert.equal(outputFile('es', 'blog'), 'es/blog/index.html');

  assert.equal(outputFile('en', 'post', 'slug'), 'blog/posts/slug/index.html');
  assert.equal(outputFile('nl', 'post', 'slug'), 'nl/blog/posts/slug/index.html');
  assert.equal(outputFile('es', 'post', 'slug'), 'es/blog/posts/slug/index.html');
});

test('alternateLinks renders absolute hreflang links including x-default', () => {
  const html = alternateLinks('post', 'slug');

  assert.match(
    html,
    /<link rel="alternate" hreflang="en" href="https:\/\/aardbol\.dev\/blog\/posts\/slug\/">/,
  );
  assert.match(
    html,
    /<link rel="alternate" hreflang="nl" href="https:\/\/aardbol\.dev\/nl\/blog\/posts\/slug\/">/,
  );
  assert.match(
    html,
    /<link rel="alternate" hreflang="es" href="https:\/\/aardbol\.dev\/es\/blog\/posts\/slug\/">/,
  );
  assert.match(
    html,
    /<link rel="alternate" hreflang="x-default" href="https:\/\/aardbol\.dev\/blog\/posts\/slug\/">/,
  );

  const homeLinks = alternateLinks('home');
  assert.match(homeLinks, /hreflang="en" href="https:\/\/aardbol\.dev\/"/);
  assert.match(homeLinks, /hreflang="nl" href="https:\/\/aardbol\.dev\/nl\/"/);
  assert.match(homeLinks, /hreflang="es" href="https:\/\/aardbol\.dev\/es\/"/);
});

function anchorsFrom(html) {
  return [...html.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].map((match) => {
    const attrs = Object.fromEntries(
      [...match[1].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(([, key, value]) => [
        key,
        value,
      ]),
    );
    return { attrs, text: match[2] };
  });
}

test('renderLanguageSwitch renders locale links and marks only the current locale', () => {
  const html = renderLanguageSwitch('nl', 'blog');

  assert.match(html, /<nav class="lang-switch" aria-label="Language">/);

  const anchors = anchorsFrom(html);
  assert.equal(anchors.length, 3);
  assert.deepEqual(
    anchors.map((a) => [a.text, a.attrs['data-lang'], a.attrs.href]),
    [
      ['EN', 'en', '/blog/'],
      ['NL', 'nl', '/nl/blog/'],
      ['ES', 'es', '/es/blog/'],
    ],
  );
  assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
  assert.equal(anchors[1].attrs['aria-current'], 'page');
  assert.equal(anchors[0].attrs['aria-current'], undefined);
  assert.equal(anchors[2].attrs['aria-current'], undefined);
});

test('renderLanguageSwitch supports post pages and a localized aria-label', () => {
  const html = renderLanguageSwitch('es', 'post', 'slug', 'Idioma');

  assert.match(html, /aria-label="Idioma"/);
  const anchors = anchorsFrom(html);
  assert.deepEqual(
    anchors.map((a) => [a.attrs['data-lang'], a.attrs.href]),
    [
      ['en', '/blog/posts/slug/'],
      ['nl', '/nl/blog/posts/slug/'],
      ['es', '/es/blog/posts/slug/'],
    ],
  );
  assert.equal(anchors[2].attrs['aria-current'], 'page');
});

test('redirectScript respects stored locale on root with search and router hash', () => {
  assert.deepEqual(
    runRedirect({ stored: 'nl', search: '?a=1', hash: '#/tag/Linux' }),
    ['/nl/?a=1#/tag/Linux'],
  );
  assert.deepEqual(runRedirect({ stored: 'es' }), ['/es/']);
  assert.deepEqual(runRedirect({ stored: 'NL' }), ['/nl/']);
});

test('redirectScript keeps stored English preference even for Dutch browser', () => {
  assert.deepEqual(
    runRedirect({ stored: 'en', languages: ['nl-NL', 'en-US'], language: 'nl-NL' }),
    [],
  );
  assert.deepEqual(
    runRedirect({ stored: 'EN', languages: ['es-ES'], language: 'es-ES' }),
    [],
  );
});

test('redirectScript uses first matching browser language when no choice is stored', () => {
  assert.deepEqual(
    runRedirect({ languages: ['nl-NL', 'en-US'], language: 'nl-NL' }),
    ['/nl/'],
  );
  assert.deepEqual(
    runRedirect({ languages: ['es-ES', 'en'], language: 'es-ES' }),
    ['/es/'],
  );
  assert.deepEqual(
    runRedirect({ languages: ['fr-FR', 'es-ES'], language: 'fr-FR' }),
    ['/es/'],
  );
  assert.deepEqual(runRedirect({ languages: ['fr-FR', 'en'], language: 'fr-FR' }), []);
  assert.deepEqual(runRedirect({ languages: ['fr-FR'], language: 'fr-FR' }), []);
});

test('redirectScript falls back to navigator.language', () => {
  assert.deepEqual(runRedirect({ language: 'es-MX' }), ['/es/']);
  assert.deepEqual(runRedirect({ language: 'nl-be' }), ['/nl/']);
  assert.deepEqual(runRedirect({ languages: [], language: 'es-ES' }), ['/es/']);
  assert.deepEqual(runRedirect({}), []);
});

test('redirectScript ignores locale-prefixed pages', () => {
  assert.deepEqual(
    runRedirect({ pathname: '/nl/', stored: 'es', languages: ['es-ES'] }),
    [],
  );
  assert.deepEqual(
    runRedirect({ pathname: '/nl/blog/', stored: 'nl', languages: ['nl-NL'] }),
    [],
  );
  assert.deepEqual(
    runRedirect({ pathname: '/es/blog/', stored: 'nl', languages: ['nl-NL'] }),
    [],
  );
});

test('redirectScript also handles /index.html as the root page', () => {
  assert.deepEqual(runRedirect({ pathname: '/index.html', stored: 'nl' }), ['/nl/']);
  assert.deepEqual(
    runRedirect({ pathname: '/index.html', languages: ['fr-FR'] }),
    [],
  );
});

test('redirectScript preserves query string and drops non-router hashes', () => {
  assert.deepEqual(
    runRedirect({ stored: 'es', search: '?x=1', hash: '#some-heading' }),
    ['/es/?x=1'],
  );
  assert.deepEqual(
    runRedirect({ stored: 'nl', hash: '#/tag/Linux' }),
    ['/nl/#/tag/Linux'],
  );
  assert.deepEqual(
    runRedirect({ languages: ['es-ES'], search: '?q=hello', hash: '#/tag/Spanish' }),
    ['/es/?q=hello#/tag/Spanish'],
  );
});
