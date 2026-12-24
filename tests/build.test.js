import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { LOCALES, SITE_ORIGIN, localePath } from '../scripts/i18n.js';
import { parseFrontmatter, markdownToHtml } from '../scripts/md.js';
import { validateLocalizedPosts } from '../scripts/build.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => readFileSync(join(root, relativePath), 'utf-8');
const i18n = JSON.parse(read('data/i18n.json'));

const SLUGS = readdirSync(join(root, 'data', 'blog'))
  .filter((file) => file.endsWith('.md'))
  .map((file) => file.replace(/\.md$/, ''))
  .sort();

const homeFile = (locale) => (locale === 'en' ? 'index.html' : `${locale}/index.html`);
const blogFile = (locale) => (locale === 'en' ? 'blog/index.html' : `${locale}/blog/index.html`);
const postFile = (locale, slug) =>
  locale === 'en' ? `blog/posts/${slug}/index.html` : `${locale}/blog/posts/${slug}/index.html`;

function allPages() {
  const pages = [];
  for (const locale of LOCALES) {
    pages.push({ locale, page: 'home', slug: undefined, file: homeFile(locale) });
    pages.push({ locale, page: 'blog', slug: undefined, file: blogFile(locale) });
    for (const slug of SLUGS) {
      pages.push({ locale, page: 'post', slug, file: postFile(locale, slug) });
    }
  }
  return pages;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

function decodeHtml(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function anchorsFrom(fragment) {
  return [...fragment.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].map((match) => ({
    attrs: Object.fromEntries(
      [...match[1].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]),
    ),
    text: match[2],
  }));
}

function languageSwitchAnchors(html, context) {
  const nav = html.match(/<nav class="lang-switch"[\s\S]*?<\/nav>/);
  assert.ok(nav, `${context}: missing language switch nav`);
  return anchorsFrom(nav[0]);
}

function uiData(html, context) {
  const match = html.match(/<script type="application\/json" id="ui-data">([\s\S]*?)<\/script>/);
  assert.ok(match, `${context}: missing #ui-data`);
  return JSON.parse(match[1]);
}

function countPre(html) {
  return (html.match(/<pre(?:\s|>)/g) || []).length;
}

function makePost(slug, markdown) {
  const { meta, body } = parseFrontmatter(markdown);
  return {
    slug,
    title: meta.title,
    date: meta.date,
    summary: meta.summary,
    tags: meta.tags || [],
    meta,
    body,
    content: markdownToHtml(body),
  };
}

const SAMPLE_ENGLISH_POST = `---
title: Demo post
date: 2026-01-01
summary: Demo summary
tags:
- Linux
---
Intro paragraph.

## Section

Another paragraph.

\`\`\`bash
echo hi
\`\`\`
`;

before(() => {
  execFileSync(process.execPath, ['scripts/build.js'], { cwd: root, stdio: 'pipe' });
});

test('build emits 3 home pages, 3 blog index pages, and 12 post pages', () => {
  assert.equal(SLUGS.length, 4);
  for (const locale of LOCALES) {
    assert.ok(existsSync(join(root, homeFile(locale))), `missing ${homeFile(locale)}`);
    assert.ok(existsSync(join(root, blogFile(locale))), `missing ${blogFile(locale)}`);
    for (const slug of SLUGS) {
      assert.ok(
        existsSync(join(root, postFile(locale, slug))),
        `missing ${postFile(locale, slug)}`,
      );
    }
  }
  const postPages = allPages().filter((entry) => entry.page === 'post');
  assert.equal(postPages.length, 12);
});

test('every page has matching html lang and language switch links to equivalent pages', () => {
  for (const { locale, page, slug, file } of allPages()) {
    const html = read(file);
    const context = `${locale}/${page}${slug ? `/${slug}` : ''} (${file})`;
    const langMatch = html.match(/<html lang="([^"]+)">/);
    assert.ok(langMatch, `${context}: missing html lang`);
    assert.equal(langMatch[1], i18n[locale].htmlLang, `${context}: html lang`);

    const anchors = languageSwitchAnchors(html, context);
    assert.deepEqual(
      anchors.map((anchor) => anchor.attrs['data-lang']),
      [...LOCALES],
      `${context}: switch locales`,
    );
    assert.deepEqual(
      anchors.map((anchor) => anchor.text),
      ['EN', 'NL', 'ES'],
      `${context}: switch labels`,
    );
    for (const anchor of anchors) {
      const targetLocale = anchor.attrs['data-lang'];
      assert.equal(
        anchor.attrs.href,
        localePath(targetLocale, page, slug),
        `${context}: ${targetLocale} switch href`,
      );
      if (targetLocale === locale) {
        assert.equal(anchor.attrs['aria-current'], 'page', `${context}: active aria-current`);
      } else {
        assert.equal(anchor.attrs['aria-current'], undefined, `${context}: inactive aria-current`);
      }
    }
  }
});

test('every page has hreflang alternates for en, nl, es, and x-default', () => {
  for (const { locale, page, slug, file } of allPages()) {
    const html = read(file);
    const context = `${locale}/${page}${slug ? `/${slug}` : ''} (${file})`;
    const alternates = Object.fromEntries(
      [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map(
        ([, hreflang, href]) => [hreflang, href],
      ),
    );
    assert.deepEqual(
      Object.keys(alternates).sort(),
      ['en', 'es', 'nl', 'x-default'],
      `${context}: alternate locales`,
    );
    for (const alternateLocale of LOCALES) {
      assert.equal(
        alternates[alternateLocale],
        `${SITE_ORIGIN}${localePath(alternateLocale, page, slug)}`,
        `${context}: ${alternateLocale} alternate`,
      );
    }
    assert.equal(
      alternates['x-default'],
      `${SITE_ORIGIN}${localePath('en', page, slug)}`,
      `${context}: x-default alternate`,
    );
  }
});

test('root index.html has the redirect script only in English home head', () => {
  const rootHtml = read('index.html');
  const head = rootHtml.slice(0, rootHtml.indexOf('</head>'));
  assert.match(head, /localStorage\.getItem\(['"]lang['"]\)/);
  assert.match(head, /navigator\.languages/);
  assert.match(head, /location\.replace/);

  for (const locale of ['nl', 'es']) {
    const html = read(homeFile(locale));
    const localeHead = html.slice(0, html.indexOf('</head>'));
    assert.doesNotMatch(localeHead, /localStorage\.getItem\(['"]lang['"]\)/);
    assert.doesNotMatch(localeHead, /location\.replace/);
    assert.doesNotMatch(html, /location\.replace/);
  }
});

test('/nl/blog/ embeds Dutch #ui-data filter strings before module script', () => {
  const html = read('nl/blog/index.html');
  const data = uiData(html, 'nl blog index');
  assert.ok(data.blog, 'expected blog section in #ui-data');
  assert.equal(data.blog.filterByTag, i18n.nl.blog.filterByTag);
  assert.equal(data.blog.filterByTag, 'Filter op tag');
  assert.equal(data.blog.clearFilter, i18n.nl.blog.clearFilter);
  assert.equal(data.blog.noMatch, i18n.nl.blog.noMatch);
  assert.equal(data.blog.filterNotice, i18n.nl.blog.filterNotice);
  assert.ok(
    html.indexOf('id="ui-data"') < html.indexOf('src="/js/blog.js"'),
    '#ui-data must precede the module script',
  );
});

test('/es/ post page is localized, keeps structure, and has the same <pre> count as English', () => {
  const slug = 'shanwan-gamepad-linux-xinput-fix';
  const esHtml = read(postFile('es', slug));
  const enHtml = read(postFile('en', slug));
  const { meta: esMeta } = parseFrontmatter(read(`data/blog/es/${slug}.md`));
  const es = i18n.es;

  assert.ok(
    esHtml.includes(`<h1>${escapeHtml(esMeta.title)}</h1>`),
    'missing Spanish post title in h1',
  );
  assert.ok(
    esHtml.includes(`<title>${escapeHtml(esMeta.title)} — aardbol.dev</title>`),
    'missing Spanish post title in title tag',
  );
  const lede = esHtml.match(/<p class="post-lede">([\s\S]*?)<\/p>/);
  assert.ok(lede, 'missing post-lede');
  assert.equal(decodeHtml(lede[1]), esMeta.summary, 'Spanish summary in post-lede');

  assert.ok(esHtml.includes(`>${escapeHtml(es.nav.projects)}</a>`), 'localized Projects nav');
  assert.ok(esHtml.includes(`>${escapeHtml(es.nav.blog)}</a>`), 'localized Blog nav');
  assert.ok(
    esHtml.includes(`aria-label="${escapeAttr(es.nav.languageLabel)}"`),
    'localized language switch label',
  );
  assert.ok(
    esHtml.includes(`<a href="/es/blog/">${escapeHtml(es.blog.backToBlog)}</a>`),
    'localized back link',
  );
  assert.ok(!esHtml.includes('← ←'), 'back link must not double the arrow');
  assert.ok(
    esHtml.includes(`<h2>${escapeHtml(es.blog.contents)}</h2>`),
    'localized TOC heading',
  );
  assert.ok(
    esHtml.includes(`data-light-label="${escapeAttr(es.theme.light)}"`) &&
      esHtml.includes(`data-dark-label="${escapeAttr(es.theme.dark)}"`) &&
      esHtml.includes(`data-toggle-label="${escapeAttr(es.theme.toggle)}"`),
    'localized theme labels',
  );
  assert.equal(countPre(esHtml), countPre(enHtml), 'same number of <pre> blocks as English');
  assert.ok(countPre(enHtml) > 0);
});

test('project cards remain English on Dutch and Spanish homes', () => {
  const extractProjectList = (html) => {
    const match = html.match(/<main id="content">([\s\S]*?)<\/main>/);
    assert.ok(match, 'missing project list main');
    return match[1];
  };
  const englishList = extractProjectList(read(homeFile('en')));
  const projects = JSON.parse(read('data/projects.json'));
  for (const project of projects) {
    assert.ok(
      englishList.includes(escapeHtml(project.title)),
      `English project card missing: ${project.title}`,
    );
  }
  for (const locale of ['nl', 'es']) {
    assert.equal(extractProjectList(read(homeFile(locale))), englishList, `${locale} home project list`);
  }
});

test('validateLocalizedPosts rejects missing slugs with locale/slug error', () => {
  const english = [makePost('demo', SAMPLE_ENGLISH_POST)];
  assert.throws(
    () => validateLocalizedPosts('nl', english, []),
    /Translation validation failed for nl\/demo: missing translation/,
  );
});

test('validateLocalizedPosts rejects fenced code block mismatches', () => {
  const english = [makePost('demo', SAMPLE_ENGLISH_POST)];
  const localizedMarkdown = `---
title: Demo
date: 2026-01-01
summary: Demo
tags:
- Linux
---
Inleiding.

## Sectie

Nog een alinea.

\`\`\`bash
echo bye
\`\`\`
`;
  const localized = [makePost('demo', localizedMarkdown)];
  assert.throws(
    () => validateLocalizedPosts('nl', english, localized),
    /Translation validation failed for nl\/demo: fenced code block 1 differs from English/,
  );
});

test('validateLocalizedPosts rejects rendered block structure mismatches', () => {
  const english = [makePost('demo', SAMPLE_ENGLISH_POST)];
  const localizedMarkdown = `---
title: Demo
date: 2026-01-01
summary: Demo
tags:
- Linux
---
Inleiding.
## Sectie

Nog een alinea.

\`\`\`bash
echo hi
\`\`\`
`;
  const localized = [makePost('demo', localizedMarkdown)];
  assert.throws(
    () => validateLocalizedPosts('nl', english, localized),
    /Translation validation failed for nl\/demo: rendered block structure differs from English/,
  );
});

test('validateLocalizedPosts rejects date and tag mismatches', () => {
  const english = [makePost('demo', SAMPLE_ENGLISH_POST)];
  const badDate = makePost(
    'demo',
    SAMPLE_ENGLISH_POST.replace('date: 2026-01-01', 'date: 2026-01-02'),
  );
  assert.throws(
    () => validateLocalizedPosts('nl', english, [badDate]),
    /Translation validation failed for nl\/demo: date mismatch/,
  );

  const badTags = makePost(
    'demo',
    SAMPLE_ENGLISH_POST.replace('tags:\n- Linux', 'tags:\n- Windows'),
  );
  assert.throws(
    () => validateLocalizedPosts('es', english, [badTags]),
    /Translation validation failed for es\/demo: tags mismatch/,
  );
});
