(() => {
  const $ = id => document.getElementById(id);
  const path = '/internal/files';
  const maxFileSize = 25 * 1024 * 1024;
  let busy = false;
  let filesLoaded = false;
  let clipboardRead = null;
  let files = [];
  const selectedFiles = new Set();
  let shareFile = null;

  const previewDialog = $('file-preview');
  const previewBody = $('preview-body');
  const pasteDialog = $('paste-dialog');
  const pasteTarget = $('paste-target');
  const pasteHelp = $('paste-help');
  const pasteInstructions = pasteHelp.textContent;
  const textLimit = 512 * 1024;
  const csvRowLimit = 201;
  const csvColumnLimit = 50;
  const markdownTypes = new Set(['md', 'markdown', 'mdown', 'mkd']);
  const textTypes = new Set(('txt text log tsv json jsonl ndjson xml yaml yml toml ini cfg conf env sql html htm css scss js mjs cjs ts jsx tsx py rb sh bash ps1 bat cmd go rs c h cpp hpp cs java php swift kt diff patch rtf svg srt vtt').split(' '));
  const mediaTypes = {
    jpg: ['img', 'image/jpeg'], jpeg: ['img', 'image/jpeg'], png: ['img', 'image/png'],
    gif: ['img', 'image/gif'], webp: ['img', 'image/webp'], avif: ['img', 'image/avif'],
    bmp: ['img', 'image/bmp'], tiff: ['img', 'image/tiff'], heic: ['img', 'image/heic'], ico: ['img', 'image/x-icon'],
    wav: ['audio', 'audio/wav'], mp3: ['audio', 'audio/mpeg'], m4a: ['audio', 'audio/mp4'],
    aac: ['audio', 'audio/aac'], flac: ['audio', 'audio/flac'], oga: ['audio', 'audio/ogg'],
    ogg: ['audio', 'audio/ogg'], opus: ['audio', 'audio/ogg'],
    mp4: ['video', 'video/mp4'], m4v: ['video', 'video/mp4'],
    mov: ['video', 'video/quicktime'], webm: ['video', 'video/webm'], ogv: ['video', 'video/ogg']
  };
  const libraries = new Map();
  const cdn = 'https://cdn.jsdelivr.net/npm/';
  let preview = null;

  function previewType(filename) {
    const name = filename.toLowerCase();
    const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
    if (extension === 'pdf') return ['pdf'];
    if (extension === 'csv') return ['csv'];
    if (markdownTypes.has(extension)) return ['markdown'];
    if (textTypes.has(extension) || /^(?:readme|license|makefile|dockerfile|\.gitignore|\.gitattributes|\.env)(?:\..+)?$/.test(name)) {
      return ['text'];
    }
    return Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : null;
  }

  function fileUrl(file) {
    return path + '/' + encodeURIComponent(file.id);
  }

  function loadScript(url) {
    if (!libraries.has(url)) {
      const pending = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = url;
        script.onload = () => resolve();
        script.onerror = () => {
          script.remove();
          reject(new Error('The preview renderer could not load. You can still download the file.'));
        };
        document.head.append(script);
      }).catch(error => {
        libraries.delete(url);
        throw error;
      });
      libraries.set(url, pending);
    }
    return libraries.get(url);
  }

  function isOpen(session) {
    return preview === session && previewDialog.open;
  }

  function closePreview() {
    const session = preview;
    preview = null;
    previewBody.replaceChildren();
    $('pdf-controls').hidden = true;
    if (!session) return;
    session.abort.abort();
    if (session.url) URL.revokeObjectURL(session.url);
    session.render?.cancel();
    session.pdf?.destroy().catch(() => {});
  }

  function previewError(session, text) {
    if (!isOpen(session)) return;
    previewBody.replaceChildren();
    $('pdf-controls').hidden = true;
    $('preview-status').textContent = text;
  }

  async function readText(response) {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const head = new Uint8Array(textLimit);
    let offset = 0;
    try {
      while (offset < head.length) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value.subarray(0, head.length - offset);
        head.set(chunk, offset);
        offset += chunk.length;
      }
    } finally {
      if (offset === head.length) reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const encoding = head[0] === 255 && head[1] === 254 ? 'utf-16le'
      : head[0] === 254 && head[1] === 255 ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding).decode(head.subarray(0, offset));
  }

  function parseCsv(text, truncated) {
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    let afterQuote = false;
    let rowStart = 0;
    let limited = false;
    function appendField() {
      if (row.length < csvColumnLimit) row.push(field);
      else limited = true;
      field = '';
      afterQuote = false;
    }
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (quoted) {
        if (char === '"' && text[index + 1] === '"') {
          field += '"';
          index++;
        } else if (char === '"') {
          quoted = false;
          afterQuote = true;
        } else {
          field += char;
        }
      } else if (char === ',') {
        appendField();
      } else if (char === '\r' || char === '\n') {
        appendField();
        rows.push(row);
        row = [];
        if (char === '\r' && text[index + 1] === '\n') index++;
        rowStart = index + 1;
        if (rows.length === csvRowLimit && rowStart < text.length) return { rows, limited: true };
      } else if (afterQuote) {
        return null;
      } else if (char === '"' && !field) {
        quoted = true;
      } else {
        field += char;
      }
    }
    if (!truncated && quoted) return null;
    if (!truncated && rowStart < text.length) {
      appendField();
      rows.push(row);
    }
    return { rows, limited: truncated || limited };
  }

  function showCsv(text, truncated) {
    const parsed = parseCsv(text, truncated);
    if (!parsed) return null;
    const [header, ...rows] = parsed.rows;
    if (!header) return 'No complete CSV row fits in the preview. Download for the full file.';
    const width = Math.max(header.length, ...rows.map(row => row.length));
    const container = document.createElement('div');
    container.className = 'csv-preview';
    container.tabIndex = 0;
    container.setAttribute('role', 'region');
    container.setAttribute('aria-label', 'CSV preview');
    const table = document.createElement('table');
    function appendRow(section, values, heading) {
      const row = section.insertRow();
      for (let index = 0; index < width; index++) {
        const cell = document.createElement(heading ? 'th' : 'td');
        if (heading) cell.scope = 'col';
        cell.textContent = values[index] ?? '';
        row.append(cell);
      }
    }
    appendRow(table.createTHead(), header, true);
    const body = table.createTBody();
    for (const row of rows) appendRow(body, row, false);
    container.append(table);
    previewBody.append(container);
    return parsed.limited ? 'Preview limited to the first 512 KiB, 200 data rows, and 50 columns. Download for the full file.' : '';
  }

  async function showText(session, response, kind) {
    const text = await readText(response);
    if (!isOpen(session)) return;
    const truncated = session.file.size > textLimit;
    let status = truncated ? 'Showing the first 512 KiB. Download for the full file.' : '';
    if (kind === 'markdown') {
      await Promise.all([
        loadScript(cdn + 'marked@12.0.2/marked.min.js'),
        loadScript(cdn + 'dompurify@3.1.6/dist/purify.min.js')
      ]);
      if (!isOpen(session)) return;
      const article = document.createElement('article');
      article.className = 'markdown-preview';
      const content = DOMPurify.sanitize(marked.parse(text, { gfm: true }), {
        RETURN_DOM_FRAGMENT: true,
        ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'pre', 'code', 'table',
          'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'del', 'strong', 'em', 'br', 'hr', 'img'],
        ALLOWED_ATTR: ['start', 'colspan', 'rowspan', 'src', 'alt'],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false
      });
      for (const image of content.querySelectorAll('img')) {
        const fallback = () => image.replaceWith(document.createTextNode(image.alt || 'Image unavailable'));
        if (!/^\/internal\/files\/[0-9a-f-]{36}\/image$/.test(image.getAttribute('src') || '')) fallback();
        else image.addEventListener('error', fallback, { once: true });
      }
      article.append(content);
      previewBody.append(article);
    } else {
      if (kind === 'csv' && text) {
        const csvStatus = showCsv(text, truncated);
        if (csvStatus !== null) {
          $('preview-status').textContent = csvStatus;
          return;
        }
        status = ['Could not format this CSV as a table. Showing plain text.', status].filter(Boolean).join(' ');
      }
      const pre = document.createElement('pre');
      pre.className = 'text-preview';
      pre.textContent = text;
      previewBody.append(pre);
    }
    $('preview-status').textContent = text ? status : 'This file is empty.';
  }

  async function showMedia(session, response, tag, mime) {
    const blob = await response.blob();
    if (!isOpen(session)) return;
    const element = document.createElement(tag);
    element.className = 'media-preview';
    if (tag === 'img') {
      element.alt = session.file.name;
    } else {
      element.controls = true;
      element.preload = 'metadata';
      element.setAttribute('aria-label', session.file.name);
      if (tag === 'video') element.playsInline = true;
    }
    element.addEventListener('error', () => previewError(session, 'This file could not be played or displayed here. Try downloading it.'), { once: true });
    session.url = URL.createObjectURL(blob.slice(0, blob.size, mime));
    element.src = session.url;
    previewBody.append(element);
    $('preview-status').textContent = '';
  }

  async function pdfPage(session, number) {
    if (!isOpen(session) || session.rendering || number < 1 || number > session.document.numPages) return;
    session.rendering = true;
    $('pdf-back').disabled = $('pdf-next').disabled = true;
    $('preview-status').textContent = 'Rendering PDF…';
    try {
      const page = await session.document.getPage(number);
      if (!isOpen(session)) return;
      const dimensions = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 1536 / Math.max(dimensions.width, dimensions.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      canvas.setAttribute('aria-label', 'PDF page ' + number);
      session.render = page.render({ canvasContext: canvas.getContext('2d'), viewport });
      await session.render.promise;
      if (!isOpen(session)) return;
      session.page = number;
      previewBody.replaceChildren(canvas);
      $('pdf-page').textContent = `Page ${number} of ${session.document.numPages}`;
      $('preview-status').textContent = '';
    } catch {
      if (isOpen(session)) $('preview-status').textContent = 'This PDF page could not be rendered. You can still download the file.';
    } finally {
      session.render = null;
      session.rendering = false;
      if (isOpen(session)) {
        $('pdf-back').disabled = session.page <= 1;
        $('pdf-next').disabled = session.page >= session.document.numPages;
      }
    }
  }

  async function showPdf(session, response) {
    const data = new Uint8Array(await response.arrayBuffer());
    const pdfBuild = cdn + 'pdfjs-dist@3.11.174/build/';
    await loadScript(pdfBuild + 'pdf.min.js');
    if (!isOpen(session)) return;
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfBuild + 'pdf.worker.min.js';
    session.pdf = pdfjsLib.getDocument({ data, isEvalSupported: false, enableXfa: false, maxImageSize: 20000000 });
    session.document = await session.pdf.promise;
    if (!isOpen(session)) return;
    $('pdf-controls').hidden = false;
    $('pdf-page').textContent = '';
    await pdfPage(session, 1);
  }

  async function openPreview(file, previewType = ['info']) {
    const [kind, mime] = previewType;
    const opener = document.activeElement;
    closePreview();
    const session = { file, opener, abort: new AbortController(), page: 1 };
    preview = session;
    $('preview-title').textContent = file.name;
    $('preview-download').href = fileUrl(file);
    $('preview-download').download = file.name;
    $('preview-status').textContent = kind === 'info' ? '' : 'Loading preview…';
    previewDialog.showModal();
    if (kind === 'info') {
      const details = document.createElement('dl');
      details.className = 'file-info';
      for (const [label, value] of [
        ['Name', file.name], ['Size', size(file.size)],
        ['Added', new Date(file.createdAt).toLocaleString()], ['Tags', file.tags?.join(', ') || 'None']
      ]) {
        const term = document.createElement('dt');
        term.textContent = label;
        const description = document.createElement('dd');
        description.textContent = value;
        details.append(term, description);
      }
      previewBody.replaceChildren(details);
      return;
    }
    try {
      const response = await fetch(fileUrl(file), { signal: session.abort.signal });
      if (!response.ok) throw new Error(response.status === 401 ? 'Sign in again to preview this file.' : 'Could not load this file.');
      if (!isOpen(session)) return;
      if (kind === 'text' || kind === 'markdown' || kind === 'csv') await showText(session, response, kind);
      else if (kind === 'pdf') await showPdf(session, response);
      else await showMedia(session, response, kind, mime);
    } catch (error) {
      previewError(session, error.name === 'PasswordException'
        ? 'This PDF requires a password. Download it to open it.'
        : error.message || 'Preview unavailable. You can still download the file.');
    }
  }

  $('pdf-back').addEventListener('click', () => { if (preview) pdfPage(preview, preview.page - 1); });
  $('pdf-next').addEventListener('click', () => { if (preview) pdfPage(preview, preview.page + 1); });
  previewDialog.addEventListener('close', () => {
    if (previewDialog.open) return;
    const opener = preview?.opener;
    closePreview();
    if (opener?.isConnected) opener.focus();
  });

  let folders = [];
  let selectedFolder = null;
  let manage = null;
  let passwordMode = null;

  function currentFolder() { return folders.find(folder => folder.id === selectedFolder); }
  function folderLocked() { return !!currentFolder()?.locked; }
  function protectedFile(file) {
    for (let folder = folders.find(item => item.id === file.folderId); folder; folder = folders.find(item => item.id === folder.parentId)) {
      if (folder.protected) return true;
    }
    return false;
  }

  async function refreshFiles() {
    const [nextFiles, nextFolders] = await Promise.all([request(path), request(path + '/folders')]);
    while (selectedFolder && !nextFolders.some(folder => folder.id === selectedFolder)) {
      selectedFolder = folders.find(folder => folder.id === selectedFolder)?.parentId || null;
    }
    folders = nextFolders;
    const accessible = new Set(folders.filter(folder => !folder.locked).map(folder => folder.id));
    files = nextFiles.filter(file => file.folderId == null || accessible.has(file.folderId));
    if (preview && !files.some(file => file.id === preview.file.id)) previewDialog.close();
    filesLoaded = true;
    render();
    setBusy(busy);
  }

  function openFolderPassword(mode) {
    if (busy || !currentFolder()) return;
    passwordMode = mode;
    const existing = !!currentFolder().protected;
    const unlock = mode === 'unlock';
    $('folder-password-form').reset();
    $('folder-password-error').textContent = '';
    $('folder-password-title').textContent = unlock ? 'Unlock folder' : existing ? 'Change folder password' : 'Set folder password';
    $('folder-password-help').textContent = unlock
      ? 'Unlocks this folder for your current sign-in session. Separately protected subfolders need their own password.'
      : 'Protects this folder and all descendants. Setting or changing a password locks it in every session and revokes public links inside it. Removing protection never restores revoked links.';
    $('folder-current-label').hidden = !existing || unlock;
    $('folder-current-password').required = existing && !unlock;
    $('folder-new-label').firstChild.textContent = unlock ? 'Password ' : existing ? 'New password ' : 'Password ';
    $('folder-new-password').autocomplete = unlock ? 'current-password' : 'new-password';
    $('folder-new-password').required = true;
    $('folder-confirm-label').hidden = unlock;
    $('folder-confirm-password').required = !unlock;
    $('remove-folder-password').hidden = !existing || unlock;
    $('save-folder-password').textContent = unlock ? 'Unlock' : 'Save password';
    $('folder-password-dialog').showModal();
    $(existing && !unlock ? 'folder-current-password' : 'folder-new-password').focus();
  }

  async function changeFolderProtection(action, method, body) {
    if (busy || !selectedFolder) return;
    const id = selectedFolder;
    setBusy(true);
    $('folder-password-error').textContent = '';
    try {
      const saved = await request(`${path}/folders/${encodeURIComponent(id)}/${action}`, {
        method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
      });
      folders = folders.map(folder => folder.id === id ? saved : folder);
      if (saved.locked) folders = folders.filter(folder => folder.id === id || !inSubtree(folder, id));
      files = [];
      selectedFiles.clear();
      previewDialog.close();
      $('share-dialog').close();
      $('manage-dialog').close();
      $('folder-password-dialog').close();
      render();
      await refreshFiles();
      setBusy(false);
      $(saved.locked ? 'unlock-folder' : saved.protected ? 'lock-folder' : 'folder-protection').focus();
      message(action === 'unlock' ? 'Folder unlocked for this session.' : action === 'lock' ? 'Folder locked.' : method === 'DELETE' ? 'Folder password removed.' : 'Password saved. Folder locked.');
      try { localStorage.setItem('qt-files-protection-change', String(Date.now())); } catch {}
    } catch (error) {
      if ($('folder-password-dialog').open) $('folder-password-error').textContent = error.message;
      else message(error.message, true);
    } finally { setBusy(false); }
  }

  $('folder-protection').addEventListener('click', () => openFolderPassword('protect'));
  $('unlock-folder').addEventListener('click', () => openFolderPassword('unlock'));
  $('lock-folder').addEventListener('click', () => changeFolderProtection('lock', 'POST'));
  $('cancel-folder-password').addEventListener('click', () => $('folder-password-dialog').close());
  $('folder-password-dialog').addEventListener('close', () => $('folder-password-form').reset());
  $('folder-password-dialog').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('folder-password-form').addEventListener('submit', event => {
    event.preventDefault();
    const password = $('folder-new-password').value;
    if (passwordMode !== 'unlock' && password !== $('folder-confirm-password').value) {
      $('folder-password-error').textContent = 'Enter the same new password twice.';
      return;
    }
    changeFolderProtection(passwordMode === 'unlock' ? 'unlock' : 'protection', passwordMode === 'unlock' ? 'POST' : 'PUT', {
      password, ...(passwordMode !== 'unlock' && currentFolder()?.protected ? { currentPassword: $('folder-current-password').value } : {})
    });
  });
  $('remove-folder-password').addEventListener('click', () => {
    if (!$('folder-current-password').reportValidity() || !confirm('Remove password protection from this folder? Inherited protection will be removed from its contents.')) return;
    changeFolderProtection('protection', 'DELETE', { currentPassword: $('folder-current-password').value });
  });
  function clearFileView() {
    filesLoaded = false;
    clipboardRead = null;
    files = [];
    selectedFiles.clear();
    pasteDialog.close();
    previewDialog.close();
    closePreview();
    $('share-dialog').close();
    $('manage-dialog').close();
    $('folder-password-dialog').close();
    $('folder-password-form').reset();
    $('files').replaceChildren();
    $('folders').replaceChildren();
    updateSelectionBar();
    setBusy(busy);
  }

  function reloadFileView() {
    clearFileView();
    refreshFiles().catch(error => message(error.message, true));
  }

  window.addEventListener('storage', event => {
    if (event.key === 'qt-files-protection-change' && !busy) reloadFileView();
  });
  window.addEventListener('pagehide', clearFileView);
  window.addEventListener('pageshow', event => { if (event.persisted) reloadFileView(); });
  window.addEventListener('focus', () => {
    if (!busy && folders.some(folder => folder.protected)) {
      refreshFiles().catch(error => { clearFileView(); message(error.message, true); });
    }
  });

  function iconFor(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(ns, 'svg');
    const use = document.createElementNS(ns, 'use');
    icon.setAttribute('class', 'icon');
    icon.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#' + name + '-icon');
    icon.append(use);
    return icon;
  }

  function folderPath(id) {
    const names = [];
    for (let folder = folders.find(item => item.id === id); folder; folder = folders.find(item => item.id === folder.parentId)) {
      names.unshift(folder.name);
    }
    return names.join(' / ');
  }

  function inSubtree(folder, root) {
    if (!root) return false;
    for (let item = folder; item; item = folders.find(entry => entry.id === item.parentId)) {
      if (item.id === root) return true;
    }
    return false;
  }

  function selectFolder(id) {
    if (id !== selectedFolder) clipboardRead = null;
    selectedFolder = id;
    const url = new URL(location.href);
    if (id) url.searchParams.set('folder', id);
    else url.searchParams.delete('folder');
    history.replaceState(null, '', url);
    $('tag-filter').value = '';
    message('');
    render();
  }

  function drawFolders() {
    const children = new Map();
    for (const folder of folders) {
      if (!children.has(folder.parentId)) children.set(folder.parentId, []);
      children.get(folder.parentId).push(folder);
    }
    function row(id, label) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'folder-link';
      button.disabled = busy;
      button.title = label;
      if (id === selectedFolder) button.setAttribute('aria-current', 'location');
      const name = document.createElement('span');
      name.textContent = label;
      const locked = folders.find(folder => folder.id === id)?.locked;
      if (locked) button.setAttribute('aria-label', label + ' (locked)');
      button.append(iconFor(locked ? 'lock' : 'folder'), name);
      button.addEventListener('click', () => {
        selectFolder(id);
        $('folders').querySelector('[aria-current]').focus();
      });
      li.append(button);
      return li;
    }
    function branch(parent) {
      return [...(children.get(parent) || [])].sort((a, b) => a.name.localeCompare(b.name)).map(folder => {
        const li = row(folder.id, folder.name);
        if (children.has(folder.id)) {
          const nested = document.createElement('ul');
          nested.append(...branch(folder.id));
          li.append(nested);
        }
        return li;
      });
    }
    $('folders').replaceChildren(row(null, 'Root'), ...branch(null));
    $('folder-title').textContent = folderPath(selectedFolder) || 'Root';
    const folder = currentFolder();
    const locked = folderLocked();
    $('edit-folder').hidden = !selectedFolder || locked;
    $('folder-protection').hidden = !selectedFolder;
    $('folder-protection').textContent = folder?.protected ? 'Change password' : 'Set password';
    $('lock-folder').hidden = !folder?.protected || locked;
    $('folder-locked').hidden = !locked;
    $('files-table').hidden = locked;
    $('tag-filter').hidden = locked;
    $('new-folder').disabled = busy || locked;
  }

  function folderFiles() {
    return files.filter(file => (file.folderId ?? null) === selectedFolder);
  }

  function drawTagFilter(items) {
    const select = $('tag-filter');
    const current = select.value;
    const tags = new Map();
    for (const file of items) {
      for (const tag of file.tags || []) tags.set(tag.toLowerCase(), tag);
    }
    const options = [...tags].sort(([, a], [, b]) => a.localeCompare(b));
    select.replaceChildren(new Option('All tags', ''), ...options.map(([value, tag]) => new Option(tag, value)));
    select.value = tags.has(current) ? current : '';
    select.disabled = busy || !tags.size;
    return select.value;
  }

  function openManage(kind, item = null) {
    if (busy) return;
    manage = { kind, item };
    const isFile = kind === 'file';
    $('manage-title').textContent = isFile ? 'Edit file' : item ? 'Edit folder' : 'New folder';
    $('manage-name').value = item?.name || '';
    $('manage-tags-field').hidden = !isFile;
    $('manage-tags').value = (item?.tags || []).join('\n');
    $('manage-delete').hidden = isFile || !item;
    $('manage-error').textContent = '';
    const parent = $('manage-parent');
    const options = folders.filter(folder => !folder.locked && (isFile || !inSubtree(folder, item?.id)))
      .map(folder => new Option(folderPath(folder.id), folder.id))
      .sort((a, b) => a.text.localeCompare(b.text));
    parent.replaceChildren(new Option('Root', ''), ...options);
    parent.value = (isFile ? item.folderId : item ? item.parentId : selectedFolder) || '';
    $('manage-dialog').showModal();
    $('manage-name').focus();
  }

  async function saveManaged(event) {
    event.preventDefault();
    if (busy || !manage) return;
    const { kind, item } = manage;
    const body = { name: $('manage-name').value.trim() };
    const parent = $('manage-parent').value || null;
    const isFile = kind === 'file';
    if (isFile) {
      body.folderId = parent;
      body.tags = $('manage-tags').value.split(/\r?\n/).map(tag => tag.trim()).filter(Boolean);
    } else {
      body.parentId = parent;
    }
    if (item) {
      for (const key of Object.keys(body)) {
        if (JSON.stringify(body[key]) === JSON.stringify(item[key] ?? (key === 'tags' ? [] : null))) {
          delete body[key];
        }
      }
      if (!Object.keys(body).length) {
        $('manage-dialog').close();
        return;
      }
    }
    const base = isFile ? path : path + '/folders';
    setBusy(true);
    try {
      const saved = await request(base + (item ? '/' + encodeURIComponent(item.id) : ''), {
        method: item ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (isFile) files = files.map(file => file.id === saved.id ? saved : file);
      else if (item) folders = folders.map(folder => folder.id === saved.id ? saved : folder);
      else folders.push(saved);
      $('manage-dialog').close();
      if (!item) selectFolder(saved.id);
      else render();
      if (!isFile) await refreshFiles();
      message(isFile ? 'File updated.' : item ? 'Folder updated.' : 'Folder created.');
    } catch (error) {
      $('manage-error').textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

  async function deleteFolder() {
    const folder = manage?.item;
    if (busy || !folder || !confirm(`Delete folder “${folder.name}”?`)) return;
    setBusy(true);
    try {
      await request(path + '/folders/' + encodeURIComponent(folder.id), { method: 'DELETE' });
      folders = folders.filter(item => item.id !== folder.id);
      $('manage-dialog').close();
      selectFolder(folder.parentId);
      message('Folder deleted.');
    } catch (error) {
      $('manage-error').textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

  $('folder-toggle').addEventListener('click', () => {
    const expanded = $('folders').classList.toggle('expanded');
    $('folder-toggle').setAttribute('aria-expanded', String(expanded));
  });
  $('new-folder').addEventListener('click', () => openManage('folder'));
  $('edit-folder').addEventListener('click', () => openManage('folder', folders.find(folder => folder.id === selectedFolder)));
  $('tag-filter').addEventListener('change', render);
  $('manage-form').addEventListener('submit', saveManaged);
  $('manage-delete').addEventListener('click', deleteFolder);
  $('manage-cancel').addEventListener('click', () => $('manage-dialog').close());
  $('manage-dialog').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('share-form').addEventListener('submit', saveShare);
  $('revoke-share').addEventListener('click', revokeShare);
  $('close-share').addEventListener('click', () => $('share-dialog').close());
  $('share-dialog').addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('copy-share').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('share-url').value);
      $('share-error').textContent = 'Link copied.';
      $('share-error').removeAttribute('data-error');
    } catch {
      $('share-url').focus(); $('share-url').select();
      $('share-error').textContent = 'Select and copy the link.';
    }
  });

  function message(text, error = false) {
    $('status').textContent = text;
    $('status').toggleAttribute('data-error', error);
  }

  function size(bytes) {
    if (bytes < 1024) return bytes + ' B';
    const power = bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(bytes / 1024 ** power)
      + [' KiB', ' MiB', ' GiB'][power - 1];
  }

  function showShare(file) {
    shareFile = file;
    $('share-title').textContent = file.share ? 'Manage public link' : 'Create public link';
    $('share-file-name').textContent = file.name;
    $('share-url').value = file.share?.url || '';
    $('share-url-label').hidden = !file.share;
    $('revoke-share').hidden = !file.share;
    $('save-share').textContent = file.share ? 'Save password' : 'Create link';
    $('share-password').value = '';
    $('share-password-help').textContent = file.share
      ? `Link is ${file.share.passwordProtected ? 'password protected' : 'open'}. Enter a new password, or leave empty to clear protection without changing the URL.`
      : 'Leave empty for an open link. You can add a password later without changing the URL.';
    $('share-error').textContent = '';
    $('share-error').removeAttribute('data-error');
    $('share-dialog').showModal();
    $('share-password').focus();
  }

  async function saveShare(event) {
    event.preventDefault();
    if (!shareFile || busy) return;
    const file = shareFile;
    setBusy(true);
    $('save-share').disabled = true;
    $('share-error').textContent = 'Saving…';
    try {
      const result = await request(`${path}/${encodeURIComponent(file.id)}/share`, {
        method: file.share ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: $('share-password').value }),
      });
      file.share = result;
      $('share-url').value = result.url;
      $('share-url-label').hidden = false;
      $('revoke-share').hidden = false;
      $('share-title').textContent = 'Manage public link';
      $('save-share').textContent = 'Save password';
      $('share-password').value = '';
      $('share-password-help').textContent = `Link is ${result.passwordProtected ? 'password protected' : 'open'}. Enter a new password, or leave empty to clear protection without changing the URL.`;
      $('share-error').textContent = 'Saved. Copy the link to share it.';
      $('share-error').removeAttribute('data-error');
      render();
      message('Public link saved.');
    } catch (error) {
      $('share-error').textContent = error.message;
      $('share-error').setAttribute('data-error', '');
    } finally { $('save-share').disabled = false; setBusy(false); }
  }

  async function revokeShare() {
    if (busy || !shareFile || !shareFile.share || !confirm(`Revoke the public link for “${shareFile.name}”? The file will remain stored.`)) return;
    setBusy(true);
    $('revoke-share').disabled = true;
    try {
      await request(`${path}/${encodeURIComponent(shareFile.id)}/share`, { method: 'DELETE' });
      shareFile.share = null;
      $('share-dialog').close();
      render();
      message('Public link revoked. The file is still stored.');
    } catch (error) {
      $('share-error').textContent = error.message;
      $('share-error').setAttribute('data-error', '');
    } finally { $('revoke-share').disabled = false; setBusy(false); }
  }

  async function request(url, options) {
    const response = await fetch(url, options);
    if (response.status === 401) throw new Error('Sign in again to access your files.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The file operation failed.');
    return result;
  }

  function setBusy(value) {
    busy = value;
    $('upload').disabled = $('paste-files').disabled = !canUpload();
    $('new-folder').disabled = value || folderLocked();
    $('edit-folder').disabled = value;
    $('delete-selected').disabled = value || selectedFiles.size === 0;
    $('manage-fields').disabled = value;
    $('folder-password-fields').disabled = value;
    for (const id of ['folder-protection', 'unlock-folder', 'lock-folder']) $(id).disabled = value;
    $('tag-filter').disabled = value || $('tag-filter').options.length <= 1;
    for (const button of $('folders').querySelectorAll('button')) button.disabled = value;
    for (const control of $('files').querySelectorAll('button, input')) control.disabled = value || control.hasAttribute('data-protected-share');
  }

  function updateSelectionBar() {
    const count = selectedFiles.size;
    $('selection-count').textContent = count + ' selected';
    $('selection-bar').hidden = count === 0;
    $('delete-selected').disabled = busy || count === 0;
  }

  async function deleteSelected() {
    if (busy || selectedFiles.size === 0) return;
    const targets = folderFiles().filter(file => selectedFiles.has(file.id));
    if (!confirm('Delete ' + targets.length + ' selected ' + (targets.length === 1 ? 'file' : 'files') + '?')) return;
    setBusy(true);
    let deleted = 0;
    try {
      for (const file of targets) {
        await request(path + '/' + encodeURIComponent(file.id), { method: 'DELETE' });
        selectedFiles.delete(file.id);
        deleted++;
      }
      files = await request(path);
      render();
      message('Deleted ' + deleted + ' ' + (deleted === 1 ? 'file.' : 'files.'));
    } catch (error) {
      files = await request(path).catch(() => files.filter(file => !targets.slice(0, deleted).some(target => target.id === file.id)));
      render();
      message(error.message, true);
    } finally {
      setBusy(false);
      updateSelectionBar();
    }
  }

  function render() {
    drawFolders();
    const visibleIds = new Set(folderFiles().map(file => file.id));
    for (const id of selectedFiles) if (!visibleIds.has(id)) selectedFiles.delete(id);
    const items = folderFiles();
    const tag = drawTagFilter(items);
    const shown = tag ? items.filter(file => (file.tags || []).some(label => label.toLowerCase() === tag)) : items;
    const rows = shown.map(file => {
      const row = document.createElement('tr');
      if (file.id) row.id = 'file-' + file.id;
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'file-link';
      link.setAttribute('aria-label', 'Preview ' + file.name);
      link.addEventListener('click', () => openPreview(file, previewType(file.name) || ['info']));
      const checkLabel = document.createElement('label');
      checkLabel.className = 'file-select';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedFiles.has(file.id);
      checkbox.setAttribute('aria-label', 'Select ' + file.name);
      checkbox.addEventListener('click', event => event.stopPropagation());
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedFiles.add(file.id);
        else selectedFiles.delete(file.id);
        updateSelectionBar();
      });
      checkLabel.append(checkbox);
      const name = document.createElement('strong');
      name.className = 'file-name';
      name.textContent = file.name;
      const fileSize = document.createElement('span');
      fileSize.className = 'secondary file-size';
      fileSize.textContent = size(file.size);
      const modified = document.createElement('span');
      modified.className = 'secondary file-date';
      modified.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(file.createdAt));
      modified.title = new Date(file.createdAt).toLocaleString();
      const fileIcon = iconFor('file');
      fileIcon.classList.add('file-icon');
      link.append(fileIcon, name);
      const nameCell = document.createElement('td');
      nameCell.append(checkLabel, link);
      const dateCell = document.createElement('td');
      dateCell.append(modified);
      const sizeCell = document.createElement('td');
      sizeCell.append(fileSize);
      const tagsCell = document.createElement('td');
      const tags = document.createElement('span');
      tags.className = 'file-tags';
      tags.textContent = (file.tags || []).join(' · ');
      tags.title = tags.textContent;
      tagsCell.append(tags);
      link.title = file.name;
      row.append(nameCell, dateCell, sizeCell, tagsCell);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Delete';
      remove.className = 'danger';
      remove.setAttribute('aria-label', 'Delete ' + file.name);
      remove.disabled = busy;
      remove.addEventListener('click', () => erase(file));
      const menu = document.createElement('details');
      menu.className = 'app-actions row-menu';
      menu.name = 'files-actions';
      const trigger = document.createElement('summary');
      trigger.textContent = '⋯';
      trigger.setAttribute('aria-label', 'Actions for ' + file.name);
      const actions = document.createElement('div');
      actions.className = 'app-menu';
      menu.append(trigger, actions);
      const type = previewType(file.name);
      if (type) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Preview';
        button.setAttribute('aria-label', 'Preview ' + file.name);
        button.disabled = busy;
        button.addEventListener('click', () => openPreview(file, type));
        actions.append(button);
      }
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', 'Edit ' + file.name);
      edit.disabled = busy;
      edit.addEventListener('click', () => openManage('file', file));
      const share = document.createElement('button');
      share.type = 'button';
      share.textContent = 'Share';
      share.setAttribute('aria-label', `${file.share ? 'Manage public link for' : 'Create public link for'} ${file.name}`);
      share.disabled = busy || protectedFile(file);
      if (protectedFile(file)) { share.setAttribute('data-protected-share', ''); share.title = 'Files in protected folders cannot have public links.'; }
      share.addEventListener('click', () => showShare(file));
      const download = document.createElement('a');
      download.href = fileUrl(file);
      download.download = file.name;
      download.textContent = 'Download';
      download.className = 'menu-link';
      actions.append(download, share, edit, remove);
      const actionsCell = document.createElement('td');
      actionsCell.append(menu);
      row.append(actionsCell);
      return row;
    });
    if (!rows.length) {
      const empty = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      empty.className = 'secondary file-empty';
      cell.textContent = tag ? 'No files match this tag.' : 'No files in this folder.';
      empty.append(cell);
      rows.push(empty);
    }
    $('files').replaceChildren(...rows);
    updateSelectionBar();
    setBusy(busy);
    const used = files.reduce((total, file) => total + file.size, 0);
    $('storage-meter').value = used;
    $('usage').textContent = folders.some(folder => folder.locked) ? `${size(used)} visible · 5 GiB total limit` : `${size(used)} of 5 GiB used`;
  }

  function canUpload() {
    return filesLoaded && !busy && !folderLocked();
  }

  async function upload(selection) {
    if (!selection.length || !canUpload()) return;
    clipboardRead = null;
    setBusy(true);
    const failures = [];
    let uploaded = 0;
    try {
      for (const file of selection) {
        message('Uploading ' + file.name + '…');
        try {
          if (file.size > maxFileSize) throw new Error('Files can be up to 25 MiB.');
          const stored = await request(path, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name),
              ...(selectedFolder ? { 'X-Folder-Id': selectedFolder } : {})
            },
            body: file
          });
          files.unshift(stored);
          uploaded++;
        } catch (error) {
          failures.push(`${file.name}: ${error.message}`);
        }
      }
      render();
      message([uploaded ? `Uploaded ${uploaded} ${uploaded === 1 ? 'file' : 'files'}.` : '', ...failures].filter(Boolean).join(' '), failures.length > 0);
    } finally {
      setBusy(false);
    }
  }

  function clipboardFiles(data) {
    const selection = Array.from(data?.files || []);
    if (selection.length) return selection;
    return Array.from(data?.items || [])
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile())
      .filter(Boolean);
  }

  async function clipboardItemFile(item, index) {
    const type = item.types.find(value => /^(application|audio|font|image|video)\//.test(value));
    if (!type) return null;
    const blob = await item.getType(type);
    if (blob instanceof File && blob.name) return blob;
    const mediaExtension = Object.keys(mediaTypes).find(extension => mediaTypes[extension][1] === type);
    const subtype = type.split('/')[1];
    const extension = mediaExtension || (/^[a-z0-9]{1,12}$/.test(subtype) ? subtype : 'bin');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    return new File([blob], `Pasted-${timestamp}-${index + 1}.${extension}`, { type });
  }

  async function pasteFromClipboard() {
    if (!canUpload() || clipboardRead || document.querySelector('dialog[open]')) return;
    const destination = selectedFolder;
    const attempt = Symbol();
    clipboardRead = attempt;
    let selection = [];
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        selection = (await Promise.all(items.map(clipboardItemFile))).filter(Boolean);
      }
    } catch {
      // The browser may require its native Paste action instead.
    }
    if (clipboardRead !== attempt) return;
    clipboardRead = null;
    if (!canUpload() || destination !== selectedFolder || document.querySelector('dialog[open]')) return;
    if (selection.length) {
      upload(selection);
    } else {
      pasteHelp.textContent = pasteInstructions;
      pasteTarget.value = '';
      pasteDialog.showModal();
    }
  }

  document.addEventListener('paste', event => {
    if (event.defaultPrevented || !canUpload()) return;
    const inPasteTarget = pasteDialog.open && event.target === pasteTarget;
    if (!inPasteTarget && (document.querySelector('dialog[open]') ||
        event.target.closest?.('input, textarea, select') || event.target.isContentEditable)) return;
    const selection = clipboardFiles(event.clipboardData);
    if (!selection.length && !inPasteTarget) return;
    event.preventDefault();
    if (selection.length) {
      if (inPasteTarget) pasteDialog.close();
      upload(selection);
    } else {
      pasteHelp.textContent = 'No file was available to paste. Choose Upload files to select it.';
    }
  });

  async function erase(file) {
    if (busy || !confirm(`Delete “${file.name}”?`)) return;
    setBusy(true);
    try {
      await request(path + '/' + encodeURIComponent(file.id), { method: 'DELETE' });
      files = files.filter(entry => entry.id !== file.id);
      render();
      message('File deleted.');
    } catch (error) {
      message(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  $('delete-selected').addEventListener('click', deleteSelected);
  $('paste-files').addEventListener('click', pasteFromClipboard);
  $('upload').addEventListener('click', () => $('picker').click());
  $('picker').addEventListener('change', () => {
    const selection = Array.from($('picker').files);
    $('picker').value = '';
    upload(selection);
  });

  async function load() {
    try {
      [files, folders] = await Promise.all([request(path), request(path + '/folders')]);
      const requested = new URLSearchParams(location.search).get('folder');
      selectedFolder = folders.some(folder => folder.id === requested) ? requested : null;
      filesLoaded = true;
      render();
      const target = document.getElementById(location.hash.slice(1));
      if (target?.matches('tr[id^="file-"]')) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      }
      message('');
      setBusy(false);
    } catch (error) {
      message(error.message, true);
    }
  }

  load();
})();
