(() => {
  const $ = id => document.getElementById(id);
  const base = '/internal/links';
  let links = [];
  let pageIcons = new Map();
  let editing = null;
  let initialTags = '';
  let busy = false;

  function status(message, error = false) {
    $('links-status').textContent = message;
    $('links-status').classList.toggle('error', error);
  }

  function button(label, callback) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.addEventListener('click', callback);
    return control;
  }

  function select(link, show = Boolean(link)) {
    editing = link;
    $('link-title').value = link?.title ?? '';
    $('link-url').value = link?.url ?? '';
    $('link-description').value = link?.description ?? '';
    $('link-tags').value = link?.tags.join('\n') ?? '';
    initialTags = $('link-tags').value;
    $('save-link').textContent = link ? 'Save link' : 'Add link';
    $('links-form').hidden = !show;
    $('add-link').setAttribute('aria-expanded', String(show));
    if (show) $('link-title').focus();
  }

  function hostedPagePath(value) {
    const url = new URL(value, location.origin);
    return url.origin === location.origin && /^\/pages\/[a-z0-9-]+\/$/.test(url.pathname) ? url.pathname : null;
  }

  function draw() {
    const list = $('link-list');
    list.replaceChildren();
    for (const item of links) {
      const row = document.createElement('li');
      if (item.id) row.id = 'link-' + item.id;
      row.className = 'app-card';
      const anchor = document.createElement('a');
      anchor.className = 'app-link';
      anchor.href = item.url;
      anchor.target = '_blank';
      anchor.rel = 'noopener';

      const icon = document.createElement('span');
      icon.className = 'app-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 9h16"/></svg>';
      const iconUrl = pageIcons.get(hostedPagePath(item.url));
      if (iconUrl) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = iconUrl;
        image.addEventListener('error', () => image.remove(), { once: true });
        icon.append(image);
      }
      const copy = document.createElement('span');
      copy.className = 'app-copy';
      const title = document.createElement('strong');
      title.className = 'app-title';
      title.textContent = item.title;
      copy.append(title);
      if (item.description) {
        const description = document.createElement('span');
        description.className = 'app-description';
        description.textContent = item.description.replace(/\s+/g, ' ').trim();
        description.title = item.description;
        copy.append(description);
      }
      anchor.append(icon, copy);

      const actions = document.createElement('details');
      actions.className = 'app-actions';
      const summary = document.createElement('summary');
      summary.textContent = '⋯';
      summary.setAttribute('aria-label', 'Actions for ' + item.title);
      const menu = document.createElement('div');
      menu.className = 'app-menu';
      const edit = button('Edit', () => {
        actions.open = false;
        select(item);
      });
      const remove = button('Delete', () => {
        actions.open = false;
        if (confirm(`Delete “${item.title}”?`)) write(item, 'DELETE');
        else summary.focus();
      });
      remove.className = 'danger';
      menu.append(edit, remove);
      actions.append(summary, menu);
      row.append(anchor, actions);
      list.append(row);
    }
    $('links-empty').hidden = links.length > 0;
  }

  async function request(url, method = 'GET', payload) {
    const response = await fetch(url, {
      method,
      ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {})
    });
    if (response.status === 401) throw new Error('Sign in again to manage links.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update links.');
    return result;
  }

  async function write(item, method, payload, reset = false) {
    if (busy) return;
    busy = true;
    $('links-controls').disabled = true;
    $('add-link').disabled = true;
    status('Saving…');
    try {
      const result = await request(base + (item ? '/' + encodeURIComponent(item.id) : ''), method, payload);
      if (method === 'POST') links.unshift(result);
      else if (method === 'PUT') links = links.map(link => link.id === item.id ? result : link);
      else links = links.filter(link => link.id !== item.id);
      if (reset || (method === 'DELETE' && editing?.id === item.id)) select(null);
      draw();
      status(method === 'DELETE' ? 'Link deleted.' : 'Saved.');
    } catch (error) {
      status(error.message, true);
    } finally {
      busy = false;
      $('links-controls').disabled = false;
      $('add-link').disabled = false;
      if (reset && $('links-form').hidden) $('add-link').focus();
    }
  }

  $('links-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = $('link-title').value.trim();
    const url = $('link-url').value.trim();
    const description = $('link-description').value;
    const tagText = $('link-tags').value;
    if (!title) {
      status('Enter a title.', true);
      $('link-title').focus();
      return;
    }
    const payload = {};
    if (!editing || title !== editing.title) payload.title = title;
    if (!editing || url !== editing.url) payload.url = url;
    if (!editing || description !== editing.description) payload.description = description;
    if (!editing || tagText !== initialTags) payload.tags = tagText.split('\n').map(tag => tag.trim()).filter(Boolean);
    write(editing, editing ? 'PUT' : 'POST', payload, true);
  });

  $('add-link').addEventListener('click', () => select(null, true));
  $('cancel-link').addEventListener('click', () => {
    select(null);
    $('add-link').focus();
  });
  document.addEventListener('pointerdown', event => {
    for (const menu of $('link-list').querySelectorAll('.app-actions[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
  $('link-list').addEventListener('keydown', event => {
    const menu = event.target.closest('.app-actions[open]');
    if (menu && event.key === 'Escape') {
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });

  async function load() {
    try {
      const [savedLinks, pages] = await Promise.all([
        request(base),
        request('/internal/pages').catch(() => [])
      ]);
      links = savedLinks;
      pageIcons = new Map(pages.filter(page => page.iconUrl)
        .map(page => ['/pages/' + encodeURIComponent(page.slug) + '/', page.iconUrl]));
      draw();
      const target = document.getElementById(location.hash.slice(1));
      if (target?.matches('li[id^="link-"]')) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      }
      status('');
      $('links-controls').disabled = false;
      $('add-link').disabled = false;
    } catch (error) {
      status(error.message, true);
    }
  }

  load();
})();
