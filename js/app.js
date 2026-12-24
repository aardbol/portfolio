import { initList } from './list.js';

const FALLBACK = {
  singular: 'project',
  plural: 'projects',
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
    (data.projects && typeof data.projects === 'object' ? data.projects : null) ||
    (data.ui && data.ui.projects && typeof data.ui.projects === 'object' ? data.ui.projects : null) ||
    data;
  const ui = { ...FALLBACK };
  for (const key of Object.keys(ui)) {
    if (typeof section[key] === 'string' && section[key]) ui[key] = section[key];
  }
  return ui;
}

const ui = loadUi();

initList({
  dataId: 'projects-data',
  cardSelector: '.project-card',
  listSelector: '.project-list',
  singular: ui.singular,
  plural: ui.plural,
  ui,
  extraRoutes: { cv: '<p>CV content or redirect...</p>' },
});
