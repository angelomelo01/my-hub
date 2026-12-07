window.MarkdownRenderer = (() => {
  function slugify(s) {
    return String(s).toLowerCase().trim()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-');
  }
  function preprocess(src) {
    // Turn page-break markers into a real element, but leave fenced code alone.
    const lines = src.split('\n');
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s{0,3}(`{3,}|~{3,})/);
      if (m) {
        if (!fence) fence = m[1];
        else if (m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
        continue;
      }
      if (!fence && /^\s*(?:<!--\s*page-?break\s*-->|\\pagebreak|\\newpage)\s*$/i.test(lines[i])) {
        lines[i] = '\n<div class="page-break"></div>\n';
      }
    }
    return lines.join('\n');
  }

  function render(src, { breaks = false, highlight = true } = {}) {
    const raw = marked.parse(preprocess(src), { gfm: true, breaks });
    const clean = DOMPurify.sanitize(raw);
    // A <template> keeps images/scripts inert while we post-process.
    const tpl = document.createElement('template');
    tpl.innerHTML = clean;
    const root = tpl.content;

    // Task lists → styled boxes (the native checkbox doesn't theme or rasterize well).
    root.querySelectorAll('li input[type="checkbox"]').forEach(cb => {
      const li = cb.closest('li');
      if (!li) return;
      const checked = cb.hasAttribute('checked');
      const box = document.createElement('span');
      box.className = 'task-box' + (checked ? ' checked' : '');
      cb.remove();
      li.insertBefore(box, li.firstChild);
      li.classList.add('task');
    });

    // Stable heading ids so internal links (and the TOC) work in the preview and PDF.
    const used = new Map();
    root.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(h => {
      const base = h.id || slugify(h.textContent) || 'section';
      const n = used.get(base) || 0;
      used.set(base, n + 1);
      const slug = n ? `${base}-${n}` : base;
      h.dataset.slug = slug;
      h.id = 'h-' + slug;
    });
    root.querySelectorAll('a[href^="#"]').forEach(a => {
      let s = a.getAttribute('href').slice(1);
      try { s = decodeURIComponent(s); } catch { /* keep raw */ }
      const t = root.querySelector(`[data-slug="${CSS.escape(s)}"]`) || root.querySelector(`[data-slug="${CSS.escape(slugify(s))}"]`);
      if (t) a.setAttribute('href', '#' + t.id);
    });

    if (highlight && window.hljs) {
      root.querySelectorAll('pre > code').forEach(code => {
        const m = code.className.match(/language-([\w+#.-]+)/);
        if (!m) return;
        const lang = m[1].toLowerCase();
        if (!hljs.getLanguage(lang)) return;
        try {
          code.innerHTML = hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value;
          code.classList.add('hljs');
        } catch { /* leave plain */ }
      });
    }

    return tpl;
  }
  return { render, slugify };
})();
