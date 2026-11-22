export function parseFrontmatter(text) {
  if (!text.startsWith('---')) {
    return { meta: {}, body: text };
  }

  const end = text.indexOf('\n---', 3);
  if (end === -1) {
    throw new Error('frontmatter: missing closing ---');
  }

  const rawMeta = text.slice(3, end).trim();
  const body = text.slice(end + 4).replace(/^\n+/, '');
  const meta = {};
  const lines = rawMeta.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const [, key, value] = match;
    if (value === '') {
      const list = [];
      i += 1;
      while (i < lines.length) {
        const item = lines[i].match(/^\s*-\s+(.*)$/);
        if (item) {
          list.push(item[1].replace(/^["']|["']$/g, ''));
          i += 1;
        } else {
          break;
        }
      }
      meta[key] = list;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      meta[key] = value
        .slice(1, -1)
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean);
    } else {
      meta[key] = value.replace(/^["']|["']$/g, '');
    }
  }

  return { meta, body };
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(text) {
  return escapeHtml(text).replace(/"/g, '&quot;');
}

function inline(text) {
  let out = '';
  let i = 0;

  const readCodeSpan = () => {
    const close = text.indexOf('`', i + 1);
    if (close === -1) return null;
    const code = text.slice(i + 1, close);
    i = close + 1;
    return `<code>${escapeHtml(code)}</code>`;
  };

  const readLink = () => {
    const paren = text.indexOf('](', i + 1);
    if (paren === -1) return null;
    const urlStart = paren + 2;
    const urlEnd = text.indexOf(')', urlStart);
    if (urlEnd === -1) return null;
    const label = inline(text.slice(i + 1, paren));
    const url = text.slice(urlStart, urlEnd);
    i = urlEnd + 1;
    return `<a href="${escapeAttr(url)}">${label}</a>`;
  };

  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);

    if (ch === '`') {
      const span = readCodeSpan();
      if (span) { out += span; continue; }
    }

    const bold = rest.match(/^\*\*(.+?)\*\*/);
    if (bold) { out += `<strong>${inline(bold[1])}</strong>`; i += bold[0].length; continue; }

    const em = rest.match(/^\*([^*\n]+)\*/);
    if (em) { out += `<em>${inline(em[1])}</em>`; i += em[0].length; continue; }

    const link = rest.match(/^\[([^\]]+)\]\(([^)\s]+)\)/);
    if (link) {
      out += `<a href="${escapeAttr(link[2])}">${inline(link[1])}</a>`;
      i += link[0].length;
      continue;
    }
    if (link === null && ch === '[') {
      const l = readLink();
      if (l) { out += l; continue; }
    }

    out += escapeHtml(ch);
    i += 1;
  }

  return out;
}

function slugify(text, usedIds) {
  let slug = text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) slug = 'section';
  if (usedIds.has(slug)) {
    let n = 2;
    while (usedIds.has(`${slug}-${n}`)) n += 1;
    slug = `${slug}-${n}`;
  }
  usedIds.add(slug);
  return slug;
}

function renderBlock(block, out, usedIds) {
  if (block.type === 'code') {
    const lang = block.lang ? ` lang="${escapeAttr(block.lang)}"` : '';
    out.push(`<pre${lang}>${escapeHtml(block.code.trimEnd())}</pre>`);
    return;
  }
  if (block.type === 'heading') {
    const id = slugify(block.text, usedIds);
    out.push(`<h${block.level} id="${id}">${inline(block.text)}</h${block.level}>`);
    return;
  }
  if (block.type === 'hr') {
    out.push('<hr>');
    return;
  }
  if (block.type === 'list') {
    const tag = block.ordered ? 'ol' : 'ul';
    const items = block.items.map((item) => `<li>${inline(item)}</li>`).join('');
    out.push(`<${tag}>${items}</${tag}>`);
    return;
  }
  if (block.type === 'quote') {
    out.push(`<blockquote><p>${inline(block.text)}</p></blockquote>`);
    return;
  }
  out.push(`<p>${inline(block.text)}</p>`);
}

function isListMarker(line) {
  const ul = line.match(/^\s*[-*+]\s+(.*)$/);
  if (ul) return { ordered: false, text: ul[1] };
  const ol = line.match(/^\s*\d+\.\s+(.*)$/);
  if (ol) return { ordered: true, text: ol[1] };
  return null;
}

export function markdownToHtml(md) {
  const lines = md.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    const fence = line.match(/^```(\w+)?\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const code = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ type: 'code', lang, code: code.join('\n') });
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }

    if (/^\s*(---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      blocks.push({ type: 'quote', text: quote[1] });
      i += 1;
      continue;
    }

    const listMarker = isListMarker(line);
    if (listMarker) {
      const ordered = listMarker.ordered;
      const items = [listMarker.text];
      i += 1;
      while (i < lines.length) {
        const m = isListMarker(lines[i]);
        if (m && m.ordered === ordered) {
          items.push(m.text);
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    const para = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() !== '') {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'para', text: para.join(' ') });
  }

  const out = [];
  const usedIds = new Set();
  for (const block of blocks) {
    renderBlock(block, out, usedIds);
  }
  return out.join('\n');
}
