const DEFAULT_UI = {
  filterByTag: 'Filter by tag',
  filterNotice: 'Showing {plural} tagged "{tag}".',
  clearFilter: 'Clear filter',
  noMatch: 'No {plural} match this tag.',
  pageNotFound: 'Page not found.',
  errorLoading: 'Error loading {plural}: {error}',
};

function formatMessage(template, values) {
  return String(template ?? '').replace(/\{(tag|plural|error)\}/g, (match, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  );
}

export function initList(config) {
  const content = document.getElementById('content');
  const tagCloud = document.getElementById('tag-cloud');
  const ui = { ...DEFAULT_UI, ...(config.ui || {}) };
  const singular = config.singular || 'item';
  const plural = config.plural || 'items';
  let activeTag = null;
  let items = [];

  function loadData() {
    const el = document.getElementById(config.dataId);
    if (!el) throw new Error(`No embedded data found: #${config.dataId}`);
    return JSON.parse(el.textContent);
  }

  function router() {
    let hash = location.hash.slice(1);
    if (hash.startsWith('/')) hash = hash.slice(1);

    if (hash === '' || hash.startsWith('tag/')) {
      activeTag = hash.startsWith('tag/')
        ? decodeURIComponent(hash.split('/')[1])
        : null;
      buildTagCloud();
      filterCards();
    } else if (config.extraRoutes && config.extraRoutes[hash]) {
      content.innerHTML = config.extraRoutes[hash];
    } else {
      const p = document.createElement('p');
      p.textContent = formatMessage(ui.pageNotFound, { tag: activeTag, plural });
      content.replaceChildren(p);
    }
  }

  function buildTagCloud() {
    const counts = {};
    items.forEach(p => p.tags.forEach(t => {
      counts[t] = (counts[t] || 0) + 1;
    }));

    const maxCount = Math.max(...Object.values(counts));
    const minCount = Math.min(...Object.values(counts));
    const sortedTags = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const { h, s } = window.__theme.getAccentHSL();

    const label = document.createElement('div');
    label.className = 'tag-label';
    label.textContent = ui.filterByTag;

    const cloud = document.createElement('div');
    cloud.className = 'cloud-tags';

    sortedTags.forEach(([tag, count]) => {
      const rank = minCount === maxCount ? 0.5 : (count - minCount) / (maxCount - minCount);
      const size = 0.8 + rank * 0.55;
      const { bgAlpha, lum } = window.__theme.getBubbleVars(rank);

      const isActive = tag === activeTag;
      const targetHash = isActive ? '#/' : `#/tag/${encodeURIComponent(tag)}`;
      const inlineStyle = isActive
        ? `font-size:${size.toFixed(2)}rem`
        : `font-size:${size.toFixed(2)}rem;background:hsl(${h},${s}%,${(90 - rank * 15).toFixed(0)}%,${bgAlpha});color:hsl(${h},${s}%,${lum}%)`;

      const a = document.createElement('a');
      a.href = targetHash;
      a.className = `tag${isActive ? ' active' : ''}`;
      a.setAttribute('style', inlineStyle);
      a.title = `${count} ${count === 1 ? singular : plural}`;
      a.textContent = tag;
      cloud.appendChild(a);
    });

    tagCloud.replaceChildren(label, cloud);
  }

  function filterCards() {
    document.getElementById('filter-notice')?.remove();
    document.getElementById('no-match')?.remove();

    const cards = content.querySelectorAll(config.cardSelector);
    let visible = 0;

    cards.forEach(card => {
      if (activeTag) {
        const tags = card.dataset.tags.split(',');
        if (tags.includes(activeTag)) {
          card.classList.remove('hidden');
          visible++;
        } else {
          card.classList.add('hidden');
        }
      } else {
        card.classList.remove('hidden');
      }
    });

    if (activeTag) {
      const div = document.createElement('div');
      div.id = 'filter-notice';
      div.className = 'filter-notice';

      const values = { tag: activeTag, plural };
      const parts = String(ui.filterNotice ?? '').split('{tag}');
      parts.forEach((part, index) => {
        if (part) div.append(formatMessage(part, values));
        if (index < parts.length - 1) {
          const strong = document.createElement('strong');
          strong.textContent = activeTag;
          div.append(strong);
        }
      });

      const clear = document.createElement('a');
      clear.href = '#/';
      clear.textContent = ui.clearFilter;
      div.append(' ', clear);
      content.insertBefore(div, content.firstChild);
    }

    if (activeTag && visible === 0) {
      const noMatch = document.createElement('p');
      noMatch.id = 'no-match';
      noMatch.textContent = formatMessage(ui.noMatch, { tag: activeTag, plural });
      content.querySelector(config.listSelector)?.appendChild(noMatch);
    }
  }

  window.addEventListener('hashchange', router);
  window.addEventListener('themechange', () => buildTagCloud());

  try {
    items = loadData();
    router();
  } catch (err) {
    const p = document.createElement('p');
    p.className = 'error';
    p.textContent = formatMessage(ui.errorLoading, {
      tag: activeTag,
      plural,
      error: err.message,
    });
    content.replaceChildren(p);
    console.error(err);
  }
}
