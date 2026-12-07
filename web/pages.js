(() => {
  const $ = id => document.getElementById(id);
  const base = '/internal/pages';
  const maxBytes = 1024 * 1024;
  let pages = [];
  let replacing = false;
  let busy = false;
  let groupingPage = null;
  let groupingBusy = false;

  async function request(url, method = 'GET', payload) {
    const response = await fetch(url, {
      method,
      ...(payload !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
    });
    let value = {};
    try { value = await response.json(); } catch {}
    if (!response.ok) throw new Error(value.error || (response.status === 401 ? 'Sign in again to manage pages.' : 'Could not update pages.'));
    return value;
  }

  function setStatus(message, error = false) {
    $('status').textContent = message;
    $('status').toggleAttribute('data-error', error);
  }

  async function refresh() {
    pages = await request(base);
    draw();
  }

  function draw() {
    const list = $('pages-list');
    const favorites = $('favorite-links');
    const expanded = new Set([...list.querySelectorAll('.page-group[open]')].map(group => group.dataset.group));
    list.replaceChildren();
    favorites.replaceChildren();
    const marked = pages.filter(page => page.favoriteOrder != null)
      .sort((a, b) => a.favoriteOrder - b.favoriteOrder);
    $('favorites').hidden = !marked.length;
    const links = new Map();
    const groups = new Map();
    const groupNames = [...new Set(pages.map(page => page.group).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    $('page-groups').replaceChildren(...groupNames.map(name => new Option(name, name)));
    for (const name of groupNames) {
      const entry = document.createElement('li');
      entry.className = 'page-group-entry';
      const details = document.createElement('details');
      details.className = 'page-group';
      details.dataset.group = name;
      details.open = expanded.has(name);
      const summary = document.createElement('summary');
      summary.className = 'app-link';
      const icon = document.createElement('span');
      icon.className = 'app-icon group-icon';
      icon.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>';
      const copy = document.createElement('span');
      copy.className = 'app-copy';
      const title = document.createElement('strong');
      title.className = 'app-title';
      title.textContent = name;
      const count = document.createElement('small');
      count.className = 'app-description';
      const total = pages.filter(page => page.group === name).length;
      count.textContent = `${total} ${total === 1 ? 'page' : 'pages'}`;
      copy.append(title, count);
      summary.append(icon, copy);
      const children = document.createElement('ul');
      children.className = 'card-grid';
      children.setAttribute('aria-label', name + ' pages');
      details.append(summary, children);
      entry.append(details);
      groups.set(name, { entry, children });
    }
    for (const page of pages) {
      const card = document.createElement('li');
      card.className = 'app-card';
      card.dataset.slug = page.slug;
      const link = document.createElement('a');
      link.href = '/pages/' + encodeURIComponent(page.slug) + '/';
      link.target = '_blank';
      link.rel = 'noopener';
      link.title = page.title;
      if (page.iconUrl) {
        const icon = document.createElement('img');
        icon.className = 'hub-page-icon';
        icon.alt = '';
        icon.src = page.iconUrl;
        link.append(icon);
      }
      const title = document.createElement('strong');
      title.textContent = page.title;
      link.append(title);
      links.set(page.slug, link.cloneNode(true));
      const slug = document.createElement('small');
      slug.textContent = page.slug;
      link.className = 'app-link';
      const image = link.querySelector('img');
      const badge = document.createElement('span');
      badge.className = 'app-icon';
      if (image) badge.append(image);
      else badge.textContent = page.title.trim().charAt(0);
      const copy = document.createElement('span');
      copy.className = 'app-copy';
      title.className = 'app-title';
      const prefix = page.group ? page.group + ' - ' : '';
      if (prefix && page.title.toLocaleLowerCase().startsWith(prefix.toLocaleLowerCase())) {
        title.textContent = page.title.slice(prefix.length);
        link.setAttribute('aria-label', page.title);
      }
      slug.className = 'app-description';
      copy.append(title, slug);
      link.replaceChildren(badge, copy);
      const menu = document.createElement('details');
      menu.className = 'app-actions';
      const summary = document.createElement('summary');
      summary.textContent = '⋯';
      summary.setAttribute('aria-label', 'Manage ' + page.title);
      const actions = document.createElement('div');
      actions.className = 'app-menu';
      menu.append(summary, actions);
      function action(label, callback) {
        const button = document.createElement('button');
        button.textContent = label;
        if (label === 'Delete page' || label === 'Remove icon') button.className = 'danger';
        button.onclick = async () => {
          menu.open = false;
          try { await callback(); } catch (error) { setStatus(error.message, true); }
        };
        actions.append(button);
      }
      const endpoint = base + '/' + page.slug;
      action(page.favoriteOrder == null ? 'Add to favorites' : 'Remove from favorites', async () => {
        await request(endpoint + '/favorite', page.favoriteOrder == null ? 'PUT' : 'DELETE');
        await refresh();
        setStatus('');
      });
      action('Move to group', () => {
        groupingPage = page;
        $('group-page-name').textContent = page.title;
        $('group-name').value = page.group || '';
        $('group-error').textContent = '';
        $('group-dialog').showModal();
        $('group-name').focus();
      });
      action('Replace page', () => loadForReplace(page.slug));
      action('Set icon', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/png,image/jpeg';
        input.onchange = async () => {
          const file = input.files[0];
          if (!file) return;
          try {
            if (file.size > 524288) throw new Error('Choose an icon under 512 KiB.');
            const reader = new FileReader();
            const data = await new Promise((resolve, reject) => {
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.onerror = () => reject(new Error('Could not read icon.'));
              reader.readAsDataURL(file);
            });
            await request(endpoint + '/icon', 'POST', {contentBase64: data});
            await refresh();
          } catch (error) { setStatus(error.message, true); }
        };
        input.click();
      });
      if (page.iconUrl) action('Remove icon', async () => {
        await request(endpoint + '/icon', 'DELETE');
        await refresh();
      });
      action('Delete page', () => {
        if (confirm('Delete “' + page.title + '”?')) return removePage(page);
      });
      card.append(link, menu);
      (page.group ? groups.get(page.group).children : list).append(card);
    }
    list.append(...[...groups.values()].map(group => group.entry));
    favorites.append(...marked.map(page => links.get(page.slug)));
    $('empty').hidden = pages.length > 0;
  }

  function clearForm() {
    $('page-form').reset();
    $('page-slug').readOnly = false;
    $('cancel-page').hidden = true;
    $('save-page').textContent = 'Save page';
    replacing = false;
    $('html-file').value = '';
  }

  async function loadForReplace(slug) {
    setStatus('Loading page…');
    try {
      const page = await request(`${base}/${encodeURIComponent(slug)}`);
      $('page-form').hidden = false;
      $('page-slug').value = page.slug;
      $('page-slug').readOnly = true;
      $('page-title-input').value = page.title;
      $('page-html').value = page.html;
      $('page-group').value = page.group || '';
      $('cancel-page').hidden = false;
      $('save-page').textContent = 'Replace page';
      replacing = true;
      $('page-title-input').focus();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setStatus('');
    } catch (error) { setStatus(error.message, true); }
  }

  async function removePage(page) {
    try {
      await request(`${base}/${encodeURIComponent(page.slug)}`, 'DELETE');
      pages = pages.filter(item => item.slug !== page.slug);
      draw(); setStatus('Page deleted.');
    } catch (error) { setStatus(error.message, true); }
  }

  $('cancel-group').addEventListener('click', () => { if (!groupingBusy) $('group-dialog').close(); });
  $('group-dialog').addEventListener('cancel', event => { if (groupingBusy) event.preventDefault(); });
  $('group-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!groupingPage || groupingBusy) return;
    groupingBusy = true;
    for (const control of $('group-form').elements) control.disabled = true;
    $('group-error').textContent = '';
    try {
      const saved = await request(`${base}/${encodeURIComponent(groupingPage.slug)}/group`, 'PUT', {
        group: $('group-name').value.trim() || null
      });
      // Update the known page without replacing its HTML or refetching unrelated content.
      const page = pages.find(item => item.slug === groupingPage.slug);
      if (page) page.group = saved.group;
      $('group-dialog').close();
      draw();
      const target = saved.group
        ? [...$('pages-list').querySelectorAll('.page-group')].find(item => item.dataset.group === saved.group)?.querySelector('summary')
        : [...$('pages-list').querySelectorAll('.app-card')].find(item => item.dataset.slug === groupingPage.slug)?.querySelector('summary');
      target?.focus();
      setStatus(saved.group ? `Moved to ${saved.group}.` : 'Page is now ungrouped.');
    } catch (error) { $('group-error').textContent = error.message; }
    finally {
      groupingBusy = false;
      for (const control of $('group-form').elements) control.disabled = false;
    }
  });

  $('new-page').addEventListener('click', () => {
    clearForm();
    $('page-form').hidden = false;
    $('page-slug').focus();
  });
  $('cancel-page').addEventListener('click', () => { clearForm(); $('page-form').hidden = true; });
  $('html-file').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > maxBytes) { setStatus('HTML file exceeds the 1 MiB limit.', true); event.target.value = ''; return; }
    try {
      $('page-html').value = await file.text();
      if (!$('page-title-input').value) $('page-title-input').value = file.name.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ');
      setStatus(`Loaded ${file.name} (${file.size.toLocaleString()} bytes).`);
    } catch { setStatus('Could not read that HTML file.', true); }
  });
  $('page-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const slug = $('page-slug').value.trim();
    const title = $('page-title-input').value.trim();
    const html = $('page-html').value;
    if (!/^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(slug)) { setStatus('Use a lowercase slug with letters, digits, and hyphens.', true); $('page-slug').focus(); return; }
    if (!html.trim()) { setStatus('Choose or paste an HTML page.', true); $('page-html').focus(); return; }
    if (new TextEncoder().encode(html).byteLength > maxBytes) { setStatus('HTML exceeds the 1 MiB limit.', true); $('page-html').focus(); return; }
    busy = true; $('save-page').disabled = true; setStatus('Saving…');
    try {
      await request(`${base}/${encodeURIComponent(slug)}`, 'PUT', { title, html, group: $('page-group').value.trim() || null });
      await refresh();
      clearForm(); $('page-form').hidden = true;
      setStatus('Page saved.');
    } catch (error) { setStatus(error.message, true); }
    finally { busy = false; $('save-page').disabled = false; }
  });

  (async () => {
    try { pages = await request(base); draw(); $('page-form').hidden = true; setStatus(''); }
    catch (error) { setStatus(error.message, true); }
  })();
})();
