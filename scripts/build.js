import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontmatter, markdownToHtml } from './md.js';
import {
  LOCALES,
  localePath,
  outputFile,
  alternateLinks,
  renderLanguageSwitch,
  redirectScript,
} from './i18n.js';

let hljs;
try {
  hljs = (await import('highlight.js')).default;
} catch {
  console.warn('highlight.js not found — code blocks will not be highlighted. Run: npm install');
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const FOOTER = `<footer><p><a href="https://github.com/aardbol" target="_blank" rel="noopener" class="icon-link"><svg height="14" width="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"></path></svg>github.com/aardbol</a></p></footer>`;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;');
}

function buildPage(templatePath, outputPath, data) {
  let html = readFileSync(resolve(root, templatePath), 'utf-8');
  for (const [marker, content] of Object.entries(data)) {
    html = html.replace(marker, () => content);
  }
  mkdirSync(dirname(resolve(root, outputPath)), { recursive: true });
  writeFileSync(resolve(root, outputPath), html);
}

function projectCards(projects) {
  return projects.map(p => {
    const tagPills = p.tags.map(t => `<span class="tag-pill">${t}</span>`).join(' ');
    return [
      `  <article class="project-card" data-tags="${p.tags.join(',')}">`,
      `    <header class="project-header">`,
      `      <h2><a href="${p.url}" target="_blank" rel="noopener">${p.title}</a></h2>`,
      `      <time>${p.date}</time>`,
      `    </header>`,
      `    <p>${p.summary}</p>`,
      `    <div class="tags">${tagPills}</div>`,
      `  </article>`,
    ].join('\n');
  }).join('\n');
}

function blogPostCards(posts, locale) {
  return posts.map(p => {
    const tagPills = p.tags.map(t => `<span class="tag-pill">${t}</span>`).join(' ');
    return [
      `  <article class="blog-post" data-tags="${p.tags.join(',')}">`,
      `    <header class="blog-post-header">`,
      `      <time>${p.date}</time>`,
      `      <span class="blog-post-sep">&middot;</span>`,
      `      <h2><a href="${localePath(locale, 'post', p.slug)}">${escapeHtml(p.title)}</a></h2>`,
      `    </header>`,
      `    <p>${escapeHtml(p.summary)}</p>`,
      `    <div class="tags">${tagPills}</div>`,
      `  </article>`,
    ].join('\n');
  }).join('\n');
}

function highlightContent(html) {
  if (!hljs) return html;
  return html.replace(/<pre lang="(\w+)">(.*?)<\/pre>/gs, (_, lang, inner) => {
    const decoded = inner.replace(/&(?:amp|lt|gt|quot|#39);/g, m => {
      switch (m) {
        case '&amp;': return '&';
        case '&lt;': return '<';
        case '&gt;': return '>';
        case '&quot;': return '"';
        case '&#39;': return "'";
        default: return m;
      }
    });
    let result;
    try {
      result = hljs.highlight(decoded, { language: lang });
    } catch {
      result = hljs.highlightAuto(decoded);
    }
    return `<pre><code class="hljs language-${result.language}">${result.value}</code></pre>`;
  });
}

function buildToc(contentHtml, contentsLabel = 'Contents') {
  const headings = [...contentHtml.matchAll(/<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g)]
    .map(([, level, id, raw]) => ({ level: Number(level), id, text: raw.replace(/<[^>]+>/g, '') }));
  if (headings.length === 0) return '';
  const sections = [];
  for (const h of headings) {
    if (h.level === 2 || sections.length === 0) sections.push({ ...h, children: [] });
    else sections[sections.length - 1].children.push(h);
  }
  const renderSection = (s) => {
    const sub = s.children.length
      ? `<ul>${s.children.map((c) => `<li><a href="#${c.id}">${c.text}</a></li>`).join('')}</ul>`
      : '';
    return `<li><a href="#${s.id}">${s.text}</a>${sub}</li>`;
  };
  return [
    '<nav class="toc" aria-label="Table of contents">',
    `<h2>${escapeHtml(contentsLabel)}</h2>`,
    `<ul>${sections.map(renderSection).join('')}</ul>`,
    '</nav>',
  ].join('\n');
}

function renderAlternateLinks(page, slug) {
  return alternateLinks(page, slug);
}

function renderNavLinks(locale, activePage, ui) {
  const links = [
    [
      'home',
      localePath(locale, 'home'),
      ui.nav.projects,
    ],
    [
      'blog',
      localePath(locale, 'blog'),
      ui.nav.blog,
    ],
  ];
  return links
    .map(([page, href, label]) => {
      const active = page === activePage ? ' class="active"' : '';
      return `      <a href="${href}"${active}>${escapeHtml(label)}</a>`;
    })
    .join('\n');
}

function themeAttrs(theme) {
  return [
    `data-light-label="${escapeAttr(theme.light)}"`,
    `data-dark-label="${escapeAttr(theme.dark)}"`,
    `data-toggle-label="${escapeAttr(theme.toggle)}"`,
    `aria-label="${escapeAttr(theme.toggle)}"`,
  ].join(' ');
}

export function extractFencedCodeBlocks(markdown) {
  const lines = String(markdown).split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const fence = lines[i].match(/^```(\w+)?\s*$/);
    if (!fence) {
      i += 1;
      continue;
    }
    const lang = fence[1] || '';
    const code = [];
    i += 1;
    while (i < lines.length && !/^```\s*$/.test(lines[i])) {
      code.push(lines[i]);
      i += 1;
    }
    i += 1;
    blocks.push({ lang, code: code.join('\n') });
  }

  return blocks;
}

export function blockStructure(html) {
  const count = (re) => (html.match(re) || []).length;
  return {
    headings: [...html.matchAll(/<h([23])(?:\s[^>]*)?>/g)].map((m) => `h${m[1]}`),
    h2: count(/<h2(?:\s[^>]*)?>/g),
    h3: count(/<h3(?:\s[^>]*)?>/g),
    p: count(/<p(?:\s[^>]*)?>/g),
    ul: count(/<ul(?:\s[^>]*)?>/g),
    li: count(/<li(?:\s[^>]*)?>/g),
    blockquote: count(/<blockquote(?:\s[^>]*)?>/g),
    pre: count(/<pre(?:\s[^>]*)?>/g),
  };
}

export function validateLocalizedPosts(locale, englishPosts, localizedPosts) {
  const englishBySlug = new Map(englishPosts.map((post) => [post.slug, post]));
  const localizedBySlug = new Map(localizedPosts.map((post) => [post.slug, post]));

  for (const [slug, english] of englishBySlug) {
    if (!localizedBySlug.has(slug)) {
      throw new Error(
        `Translation validation failed for ${locale}/${slug}: missing translation for English post`,
      );
    }

    const localized = localizedBySlug.get(slug);
    const englishDate = String(english.date ?? english.meta?.date ?? '');
    const localizedDate = String(localized.date ?? localized.meta?.date ?? '');
    if (englishDate !== localizedDate) {
      throw new Error(
        `Translation validation failed for ${locale}/${slug}: date mismatch (expected ${englishDate}, got ${localizedDate})`,
      );
    }

    const englishTags = english.tags ?? english.meta?.tags ?? [];
    const localizedTags = localized.tags ?? localized.meta?.tags ?? [];
    if (
      englishTags.length !== localizedTags.length ||
      englishTags.some((tag, index) => String(tag) !== String(localizedTags[index]))
    ) {
      throw new Error(
        `Translation validation failed for ${locale}/${slug}: tags mismatch (expected ${JSON.stringify(englishTags)}, got ${JSON.stringify(localizedTags)})`,
      );
    }

    const englishBlocks = extractFencedCodeBlocks(english.body ?? '');
    const localizedBlocks = extractFencedCodeBlocks(localized.body ?? '');
    if (englishBlocks.length !== localizedBlocks.length) {
      throw new Error(
        `Translation validation failed for ${locale}/${slug}: fenced code block count differs from English (expected ${englishBlocks.length}, got ${localizedBlocks.length})`,
      );
    }
    for (let index = 0; index < englishBlocks.length; index += 1) {
      const expected = englishBlocks[index];
      const actual = localizedBlocks[index];
      if (expected.lang !== actual.lang || expected.code !== actual.code) {
        throw new Error(
          `Translation validation failed for ${locale}/${slug}: fenced code block ${index + 1} differs from English`,
        );
      }
    }

    const englishStructure = blockStructure(english.content ?? english.html ?? '');
    const localizedStructure = blockStructure(localized.content ?? localized.html ?? '');
    const structureKeys = ['headings', 'h2', 'h3', 'p', 'ul', 'li', 'blockquote', 'pre'];
    const mismatches = structureKeys
      .filter((key) => JSON.stringify(englishStructure[key]) !== JSON.stringify(localizedStructure[key]))
      .map((key) => `${key} expected ${JSON.stringify(englishStructure[key])}, got ${JSON.stringify(localizedStructure[key])}`);
    if (mismatches.length > 0) {
      throw new Error(
        `Translation validation failed for ${locale}/${slug}: rendered block structure differs from English (${mismatches.join('; ')})`,
      );
    }
  }

  for (const slug of localizedBySlug.keys()) {
    if (!englishBySlug.has(slug)) {
      throw new Error(
        `Translation validation failed for ${locale}/${slug}: unexpected post not present in English`,
      );
    }
  }
}

function buildPostPage(locale, post, i18n) {
  const t = i18n[locale];
  const ui = t.blog;
  const outputPath = outputFile(locale, 'post', post.slug);
  const dir = resolve(root, dirname(outputPath));
  mkdirSync(dir, { recursive: true });

  const tagLinks = post.tags.map((tag) =>
    `<a href="${localePath(locale, 'blog')}#/tag/${encodeURIComponent(tag)}" class="tag-pill">${escapeHtml(tag)}</a>`,
  ).join(' ');

  const toc = buildToc(post.content, ui.contents);
  const article = [
    '    <div class="blog-content">',
    highlightContent(post.content),
    '    </div>',
    `    <div class="tags">${tagLinks}</div>`,
    '    <nav class="back-link">',
    `      <a href="${localePath(locale, 'blog')}">${escapeHtml(ui.backToBlog)}</a>`,
    '    </nav>',
  ].join('\n');

  const mainInner = toc
    ? [
        '    <div class="post-layout">',
        '      <aside class="toc-sidebar">',
        toc,
        '      </aside>',
        '      <div class="post-body">',
        article,
        '      </div>',
        '    </div>',
      ].join('\n')
    : article;
  const tocButton = toc
    ? `  <button class="go-to-toc" type="button" aria-label="Back to table of contents">
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
  </button>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="${escapeAttr(t.htmlLang)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script>(function(){var t=localStorage.getItem('theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t)}else{var d=window.matchMedia('(prefers-color-scheme:dark)').matches;document.documentElement.setAttribute('data-theme',d?'dark':'light')}})()</script>
  <title>${escapeHtml(post.title)} — aardbol.dev</title>
  <meta name="description" content="${escapeAttr(post.summary)}">
${renderAlternateLinks('post', post.slug)}
  <link rel="preconnect" href="https://fonts.bunny.net" crossorigin>
  <link rel="stylesheet" href="https://fonts.bunny.net/css?family=archivo-black:400">
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/hljs.css" id="hljs-theme">
</head>
<body class="post-page">
  <header>
    <nav class="site-nav">
${renderNavLinks(locale, 'blog', t)}
      <button class="theme-toggle" ${themeAttrs(t.theme)}></button>
    </nav>
${renderLanguageSwitch(locale, 'post', post.slug, t.nav.languageLabel)}
    <div class="post-meta"><time datetime="${escapeAttr(post.date)}">${escapeHtml(post.date)}</time></div>
    <h1>${escapeHtml(post.title)}</h1>
    <p class="post-lede">${escapeHtml(post.summary)}</p>
  </header>
  <main>
${mainInner}
  </main>
${tocButton}
  ${FOOTER}
  <script src="/js/theme.js"></script>
  <script src="/js/lang.js"></script>
  <script src="/js/toc.js"></script>
</body>
</html>`;

  writeFileSync(resolve(root, outputPath), html);
}

function renderHome(locale, projects, i18n) {
  const t = i18n[locale];
  const redirect = locale === 'en'
    ? `  <script>${redirectScript()}</script>`
    : '';
  buildPage('index.html.tmpl', outputFile(locale, 'home'), {
    '{{HTML_LANG}}': escapeAttr(t.htmlLang),
    '{{LANG_REDIRECT}}': redirect,
    '{{PAGE_TITLE}}': escapeHtml(t.home.title),
    '{{META_DESCRIPTION}}': escapeAttr(t.home.description),
    '{{ALTERNATES}}': renderAlternateLinks('home'),
    '{{NAV_LINKS}}': renderNavLinks(locale, 'home', t),
    '{{LANGUAGE_SWITCH}}': renderLanguageSwitch(locale, 'home', undefined, t.nav.languageLabel),
    '{{THEME_ATTRS}}': themeAttrs(t.theme),
    '{{HEADING}}': escapeHtml(t.home.heading),
    '{{HOME_DESCRIPTION_HTML}}': t.home.descriptionHtml,
    '{{TAG_FILTER_LABEL}}': escapeAttr(t.projects.filterByTag),
    '{{PROJECTS}}': projectCards(projects),
    '{{PROJECTS_DATA}}': JSON.stringify(projects),
    '{{UI_DATA}}': JSON.stringify({ projects: t.projects }),
  });
}

function renderBlogIndex(locale, posts, i18n) {
  const t = i18n[locale];
  buildPage('blog/index.html.tmpl', outputFile(locale, 'blog'), {
    '{{HTML_LANG}}': escapeAttr(t.htmlLang),
    '{{PAGE_TITLE}}': escapeHtml(t.blog.title),
    '{{META_DESCRIPTION}}': escapeAttr(t.blog.description),
    '{{ALTERNATES}}': renderAlternateLinks('blog'),
    '{{NAV_LINKS}}': renderNavLinks(locale, 'blog', t),
    '{{LANGUAGE_SWITCH}}': renderLanguageSwitch(locale, 'blog', undefined, t.nav.languageLabel),
    '{{THEME_ATTRS}}': themeAttrs(t.theme),
    '{{HEADING}}': escapeHtml(t.blog.heading),
    '{{TAG_FILTER_LABEL}}': escapeAttr(t.blog.filterByTag),
    '{{POSTS}}': blogPostCards(posts, locale),
    '{{BLOG_DATA}}': JSON.stringify(posts.map((post) => ({
      slug: post.slug,
      title: post.title,
      date: post.date,
      summary: post.summary,
      tags: post.tags,
      content: post.content,
    }))),
    '{{UI_DATA}}': JSON.stringify({ blog: t.blog }),
  });
}

function loadPosts(dir) {
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .map((file) => {
      const slug = file.replace(/\.md$/, '');
      const text = readFileSync(join(dir, file), 'utf-8');
      const { meta, body } = parseFrontmatter(text);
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
    });
}

export function build() {
  const i18n = JSON.parse(readFileSync(resolve(root, 'data/i18n.json'), 'utf-8'));
  const projects = JSON.parse(readFileSync(resolve(root, 'data/projects.json'), 'utf-8'));
  projects.sort((a, b) => b.date.localeCompare(a.date));

  const blogDir = resolve(root, 'data', 'blog');
  const englishPosts = loadPosts(blogDir);
  const postsByLocale = { en: englishPosts };

  for (const locale of LOCALES) {
    if (locale === 'en') continue;
    const localizedPosts = loadPosts(join(blogDir, locale));
    validateLocalizedPosts(locale, englishPosts, localizedPosts);
    postsByLocale[locale] = localizedPosts;
  }

  let postCount = 0;
  for (const locale of LOCALES) {
    const posts = postsByLocale[locale];
    posts.sort((a, b) => b.date.localeCompare(a.date));
    renderHome(locale, projects, i18n);
    renderBlogIndex(locale, posts, i18n);
    for (const post of posts) {
      buildPostPage(locale, post, i18n);
      postCount += 1;
    }
  }

  console.log(`Built ${LOCALES.length} home pages with ${projects.length} project${projects.length !== 1 ? 's' : ''}.`);
  console.log(`Built ${LOCALES.length} blog index pages and ${postCount} post pages.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  build();
}
