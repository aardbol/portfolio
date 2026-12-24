import { initList } from './list.js';

const FALLBACK = {
  singular: 'post',
  plural: 'posts',
  filterByTag: 'Filter by tag',
  filterNotice: 'Showing {plural} tagged "{tag}".',
  clearFilter: 'Clear filter',
  noMatch: 'No {plural} match this tag.',
  pageNotFound: 'Page not found.',
  errorLoading: 'Error loading {plural}: {error}',
};

function loadUi() {
  const el = document.getElementById('ui-data');
  let data = null;
  if (el) {
    try {
      data = JSON.parse(el.textContent);
    } catch (err) {
      console.error('Invalid #ui-data', err);
    }
  }
  if (!data || typeof data !== 'object') return { ...FALLBACK };

  const section =
    (data.blog && typeof data.blog === 'object' ? data.blog : null) ||
    (data.ui && data.ui.blog && typeof data.ui.blog === 'object' ? data.ui.blog : null) ||
    data;
  const ui = { ...FALLBACK };
  for (const key of Object.keys(ui)) {
    if (typeof section[key] === 'string' && section[key]) ui[key] = section[key];
  }
  return ui;
}

const ui = loadUi();

initList({
  dataId: 'blog-data',
  cardSelector: '.blog-post',
  listSelector: '.blog-list',
  singular: ui.singular,
  plural: ui.plural,
  ui,
});
