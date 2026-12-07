const $ = id => document.getElementById(id);
const editor = $('editor');
const noteText = $('text');
const noteFields = $('note-fields');
const compactNotebook = matchMedia('(max-width: 48rem)');
const fields = ['title', 'text'];
const opened = new Set();
let state;
let selected;
let dirty = false;
let busy = false;
let draftParent = null;
let unlocked = null;
let autosaveTimer;
let saveInFlight;
let composing = false;
let noteMode = 'write';
let previewTimer;
const defaultFontSize = 16;
let editorFontSize = defaultFontSize;
const autosaveDelay = 900;

const protectionIterations = 600000;
const encoder = new TextEncoder();
const notebookImage = /\/internal\/files\/[0-9a-f-]+\/image\b/;

function fromBase64(value) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

function toBase64(bytes) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

async function deriveNoteKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: protectionIterations },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

function encryptionParams(id, iv) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('my-hub-note:v1:' + id) };
}

async function protectContent(item, key, salt) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const content = encoder.encode(JSON.stringify({ title: item.title, text: item.text }));
  const ciphertext = await crypto.subtle.encrypt(encryptionParams(item.id, iv), key, content);
  item.protection = { version: 1, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
  item.title = 'Protected note';
  item.text = '';
}

async function unlockContent(item, password) {
  const { version, salt, iv, ciphertext } = item.protection;
  if (version !== 1) throw new Error('Unsupported note protection version.');
  const key = await deriveNoteKey(password, fromBase64(salt));
  const plaintext = await crypto.subtle.decrypt(encryptionParams(item.id, fromBase64(iv)), key, fromBase64(ciphertext));
  const { title, text } = JSON.parse(new TextDecoder().decode(plaintext));
  if (typeof title !== 'string' || typeof text !== 'string') throw new Error('Invalid note contents.');
  return { id: item.id, key, title, text };
}


function message(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
  $('status').toggleAttribute('data-dirty', dirty && !error);
}

function button(label, action) {
  const node = document.createElement('button');
  node.type = 'button';
  node.textContent = label;
  node.addEventListener('click', action);
  return node;
}

function current() {
  return state.items.find(item => item.id === selected);
}

function isDescendant(item, ancestor) {
  let parent = item.parent;
  while (parent) {
    if (parent === ancestor) return true;
    parent = state.items.find(folder => folder.id === parent).parent;
  }
  return false;
}

function treeIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', name === 'chevron' ? 'icon chevron' : 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#nb-' + name);
  svg.append(use);
  return svg;
}

function entryLabel(item) {
  const label = document.createElement('span');
  label.className = 'entry-label';
  label.textContent = item.title;
  return label;
}

function drawTree() {
  const children = new Map();
  for (const item of state.items) {
    if (item.kind === 'reminder') continue;
    if (!children.has(item.parent)) children.set(item.parent, []);
    children.get(item.parent).push(item);
  }
  function branch(parent) {
    const ul = document.createElement('ul');
    const items = children.get(parent) || [];
    items.sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
    for (const item of items) {
      const li = document.createElement('li');
      if (item.kind === 'folder') {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.className = 'entry folder-entry';
        summary.title = item.title;
        summary.append(treeIcon('chevron'), treeIcon('folder'), entryLabel(item));
        const edit = button('', () => selectItem(item.id));
        edit.className = 'icon-button folder-edit';
        edit.title = 'Edit folder';
        edit.setAttribute('aria-label', 'Edit folder ' + item.title);
        edit.append(treeIcon('edit'));
        if (item.id === selected) {
          summary.setAttribute('aria-current', 'true');
          edit.setAttribute('aria-current', 'true');
        }
        details.open = opened.has(item.id);
        details.addEventListener('toggle', () => {
          if (details.open) opened.add(item.id);
          else opened.delete(item.id);
        });
        details.append(summary, branch(item.id));
        li.append(details, edit);
      } else {
        const select = button('', () => selectItem(item.id));
        select.className = 'entry file';
        select.title = item.title;
        select.append(treeIcon(item.protection ? 'lock' : 'file'), entryLabel(item));
        if (item.id === selected) select.setAttribute('aria-current', 'true');
        li.append(select);
      }
      ul.append(li);
    }
    return ul;
  }
  $('tree').replaceChildren(branch(null));
}

function preview() {
  if (!window.MarkdownRenderer || !window.marked || !window.DOMPurify) {
    $('preview').textContent = 'Markdown preview is unavailable. Your note can still be saved.';
    return;
  }
  const fragment = MarkdownRenderer.render($('text').value, { breaks: true });
  for (const image of fragment.content.querySelectorAll('img[src^="/internal/files/"]')) {
    image.addEventListener('error', () => {
      image.replaceWith(document.createTextNode('Image unavailable: ' + (image.alt || 'Notebook image')));
    });
  }
  $('preview').replaceChildren(fragment.content);
}

function setMode(mode) {
  clearTimeout(previewTimer);
  noteMode = mode;
  for (const name of ['write', 'preview', 'live']) {
    $(name + '-mode').setAttribute('aria-pressed', String(mode === name));
  }
  noteText.hidden = mode === 'preview';
  $('editor-tools').hidden = noteText.hidden;
  $('preview').hidden = mode === 'write';
  noteFields.classList.toggle('live', mode === 'live');
  if (mode !== 'write') preview();
}

function scheduleLivePreview() {
  if (noteMode !== 'live' || noteFields.hidden || !$('locked-note').hidden) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(preview, 150);
}

function folderName(id) {
  const folder = state.items.find(item => item.id === id);
  return folder ? [folder.parent && folderName(folder.parent), folder.title].filter(Boolean).join(' / ') : '';
}

function updateHeader(item) {
  const path = folderName(draftParent) || 'Notebook root';
  $('folder-label').textContent = path;
  $('folder-path').title = 'Move from ' + path;
  const edited = $('edited');
  edited.hidden = !item.editedAt;
  if (item.editedAt) {
    edited.dateTime = item.editedAt;
    edited.textContent = 'Edited ' + formatDate(item.editedAt);
  }
}

function formatDate(value, includeYear = false) {
  const date = new Date(value);
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: includeYear ? 'numeric' : undefined });
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

function showSelection() {
  clearTimeout(autosaveTimer);
  clearTimeout(previewTimer);
  composing = false;
  const item = current();
  if (unlocked?.id !== item?.id) unlocked = null;
  const locked = Boolean(item?.protection && !unlocked);
  $('preview').replaceChildren();
  $('document').hidden = locked;
  $('locked-note').hidden = !locked;
  $('note-menu').hidden = locked;
  $('folder-path').disabled = locked;
  $('save').hidden = locked;
  $('open-export').hidden = locked || item?.kind !== 'note';
  $('protect-note').hidden = !state.protectedNotes || item?.kind !== 'note' || Boolean(item.protection);
  $('lock-note').hidden = !unlocked;
  dirty = false;
  $('save').disabled = true;
  editor.hidden = !item;
  $('empty-status').hidden = Boolean(item);
  $('empty-status').textContent = 'Select a note or create one.';
  $('note-menu').open = false;
  if (!item) {
    $('title').value = '';
    $('text').value = '';
  } else {
    draftParent = item.parent;
    $('title').value = unlocked?.title ?? item.title;
    $('text').value = unlocked?.text ?? item.text ?? '';
    noteFields.hidden = locked || item.kind !== 'note';
    $('mode').hidden = noteFields.hidden;
    $('editor-tools').hidden = noteFields.hidden;
    $('note-details').hidden = item.kind !== 'note';
    $('save-as-file').hidden = item.kind !== 'note';
    updateHeader(item);
    if (!noteFields.hidden) {
      setMode(noteMode === 'live' ? 'live' : notebookImage.test(noteText.value) ? 'preview' : 'write');
    }
  }
  drawTree();
}

function updateUrl() {
  history.replaceState(null, '', selected ? `?note=${encodeURIComponent(selected)}` : location.pathname);
}

function revealSelection() {
  for (let item = current(); item; item = state.items.find(entry => entry.id === item.parent)) {
    if (item.kind === 'folder') opened.add(item.id);
  }
}

async function selectItem(id) {
  if (id !== selected && !await finishEdits()) return;
  closeNotesList();
  if (id === selected) return;
  selected = id;
  updateUrl();
  showSelection();
  message('');
  const focusTarget = current().protection ? 'unlock-note'
    : compactNotebook.matches ? 'folder-path' : 'title';
  $(focusTarget).focus({ preventScroll: true });
}

function closeNotesList() {
  if (compactNotebook.matches) setNotesList(false);
}

function setNotesList(expanded) {
  $('tree').hidden = !expanded;
  $('notebook-layout').classList.toggle('notes-collapsed', !expanded);
  $('notes-toggle').setAttribute('aria-expanded', String(expanded));
}

function hasEdits() {
  const item = current();
  return $('title').value.trim() !== (unlocked?.title ?? item.title) || draftParent !== item.parent
    || (item.kind === 'note' && $('text').value !== (unlocked?.text ?? item.text));
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  if (dirty && !composing && $('title').value.trim()) {
    autosaveTimer = setTimeout(() => {
      if (busy && !saveInFlight) scheduleAutosave();
      else saveItem({ automatic: true });
    }, autosaveDelay);
  }
}

function markDirty() {
  dirty = hasEdits();
  if (!saveInFlight) message(dirty ? 'Unsaved changes' : '');
  $('save').disabled = !dirty || busy;
  scheduleAutosave();
}

function setBusy(value, { keepTyping = false } = {}) {
  busy = value;
  editor.disabled = value && !keepTyping;
  $('new-note').disabled = value;
  $('new-folder').disabled = value;
  $('save').disabled = value || !dirty;
}

async function commit(items, nextSelection, draft = null) {
  if (!draft) setBusy(true);
  message('Saving…');
  try {
    const response = await fetch('/internal/notebook', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: state.revision, items })
    });
    if (response.status === 409) {
      throw new Error('The notebook changed in another tab or device. Copy any unsaved edits, then reload.');
    }
    if (response.status === 413) throw new Error('The notebook exceeds the 1 MiB storage limit.');
    if (response.status === 400) throw new Error('The notebook could not be saved. Check folder depth and item details.');
    if (response.status === 401 || response.redirected) {
      throw new Error('Sign in again in another tab, then use Save here to retry.');
    }
    if (!response.ok) throw new Error('Could not save. Your edits are still here.');
    const { revision, timestamps } = await response.json();
    for (const item of items) Object.assign(item, timestamps?.[item.id]);
    state = { ...state, revision, items };
    selected = nextSelection;
    revealSelection();
    updateUrl();
    if (draft) {
      if (draft.unlocked && unlocked?.id === draft.unlocked.id) unlocked = draft.unlocked;
      if (!$('locked-note').hidden) {
        showSelection();
      } else {
        dirty = hasEdits();
        updateHeader(current());
        drawTree();
      }
    } else {
      showSelection();
    }
    message(draft && dirty ? 'Unsaved changes' : 'Saved.');
    return true;
  } catch (error) {
    if (editor.hidden) $('empty-status').textContent = error.message;
    else message(error.message, true);
    return false;
  } finally {
    if (!draft) setBusy(false);
  }
}

function saveItem({ automatic = false } = {}) {
  if (saveInFlight) return saveInFlight;
  if (busy || !dirty || composing) return Promise.resolve(!dirty);
  clearTimeout(autosaveTimer);
  const title = $('title').value.trim();
  if (!title) {
    message('Enter a name before saving.', true);
    if (!automatic) $('title').focus();
    return Promise.resolve(false);
  }

  const items = structuredClone(state.items);
  const item = items.find(entry => entry.id === selected);
  item.title = title;
  item.parent = draftParent;
  if (item.kind === 'note') item.text = $('text').value;
  const previous = unlocked;
  if (item.protection && !previous) return Promise.resolve(false);

  setBusy(true, { keepTyping: true });
  saveInFlight = (async () => {
    let saved = false;
    try {
      const draft = { unlocked: null };
      if (item.protection) {
        const text = item.text;
        message('Saving…');
        await protectContent(item, previous.key, fromBase64(item.protection.salt));
        draft.unlocked = { ...previous, title, text };
      }
      saved = await commit(items, item.id, draft);
      return saved;
    } catch {
      message('Could not encrypt the note. Your edits are still here.', true);
      return false;
    } finally {
      saveInFlight = null;
      setBusy(false);
      if (saved && dirty) scheduleAutosave();
    }
  })();
  return saveInFlight;
}

async function finishEdits() {
  const original = selected;
  if (saveInFlight && !await saveInFlight) return false;
  if (busy || selected !== original) return false;
  if (dirty && !await saveItem()) return false;
  if (dirty) {
    message('There are new edits. Try again after they save.');
    return false;
  }
  return selected === original && !busy;
}

async function create(kind) {
  if (!await finishEdits()) return;
  const title = kind === 'note' ? 'Untitled' : prompt('Name this folder')?.trim();
  if (!title) return;
  if (title.length > 160) {
    message('Use a name with 160 characters or fewer.', true);
    return;
  }
  const active = current();
  const parent = active?.kind === 'folder' ? active.id : active?.parent || null;
  const item = { id: crypto.randomUUID(), kind, title, parent };
  if (kind === 'note') Object.assign(item, { text: '', reminders: [] });
  await commit([...state.items, item], item.id);
  if (selected === item.id) {
    closeNotesList();
    $('title').focus();
    $('title').select();
  }
}

$('new-note').addEventListener('click', () => create('note'));
$('new-folder').addEventListener('click', event => {
  event.currentTarget.closest('details').open = false;
  create('folder');
});
const imageExtensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/avif': 'avif',
  'image/heic': 'heic', 'image/heif': 'heic', 'image/heic-sequence': 'heic',
  'image/heif-sequence': 'heic'
};

function clipboardImageExtension(file) {
  if (file.type.startsWith('image/')) return imageExtensions[file.type];
  if (!file.type || file.type === 'application/octet-stream') {
    const extension = file.name.match(/\.(png|jpe?g|gif|webp|bmp|tiff?|avif|heic|heif)$/i)?.[1].toLowerCase();
    return {jpeg: 'jpg', tif: 'tiff', heif: 'heic'}[extension] || extension;
  }
}

function filesName(title, extension) {
  const characters = Array.from(title.replace(/[\x00-\x1f\x7f/\\]/g, '-').trim());
  while (encoder.encode(characters.join('') + extension).length > 255) characters.pop();
  return (characters.join('').trim() || 'Untitled') + extension;
}

async function uploadNotebookFile(name, body, { pastedImage = false } = {}) {
  const response = await fetch('/internal/files', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(name),
      ...(pastedImage ? { 'X-Notebook-Image': '1' } : {})
    },
    body
  });
  const result = await response.json().catch(() => null);
  if (response.status === 401 || response.redirected) {
    throw new Error('Sign in to the Hub again, then retry.');
  }
  if (!response.ok || !result?.id) {
    throw new Error(result?.error || 'Files could not save the upload.');
  }
  return result;
}

$('text').addEventListener('paste', async event => {
  const clipboard = event.clipboardData;
  const files = [...(clipboard?.files || [])].filter(file => file.type.startsWith('image/') || clipboardImageExtension(file));
  if (!files.length) {
    for (const item of clipboard?.items || []) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  if (!files.length) return;
  event.preventDefault();
  if (busy) return;
  if (unlocked && !confirm('Save the pasted image in Files? It will be separate from the encrypted note.')) return;

  const text = event.currentTarget;
  const cursor = text.selectionStart;
  const references = [];
  const failures = [];
  setBusy(true);
  message('Saving pasted image' + (files.length === 1 ? '…' : 's…'));
  try {
    for (const file of files) {
      try {
        const extension = clipboardImageExtension(file);
        if (!extension) throw new Error('Use a PNG, JPEG, GIF, WebP, BMP, TIFF, AVIF or HEIC image.');
        if (!file.size) throw new Error('The clipboard image is empty.');
        if (file.size > 25 * 1024 * 1024) throw new Error('Files can be up to 25 MiB.');
        const original = file.name.replace(/\.[^.]+$/, '');
        const title = original && !/^image$/i.test(original) ? original : 'Image ' + Date.now().toString(36);
        const name = filesName(title, '.' + extension);
        const stored = await uploadNotebookFile(name, file, { pastedImage: true });
        const alt = title.replace(/[\[\]\\\r\n]/g, ' ').trim() || 'Pasted image';
        references.push(`![${alt}](/internal/files/${stored.id}/image)`);
      } catch (error) {
        failures.push(error.message || 'The upload failed.');
      }
    }
    if (references.length) {
      const before = cursor > 0 && text.value[cursor - 1] !== '\n' ? '\n' : '';
      const after = cursor < text.value.length && text.value[cursor] === '\n' ? '' : '\n';
      text.setRangeText(before + references.join('\n') + after, cursor, cursor, 'end');
      markDirty();
      scheduleLivePreview();
    }
    if (failures.length) message('Could not save ' + (files.length === 1 ? 'the image: ' : 'all images: ') +
      [...new Set(failures)].join(' '), true);
  } finally {
    setBusy(false);
    if (document.activeElement === document.body && !text.hidden) text.focus({ preventScroll: true });
  }
});

$('save-as-file').addEventListener('click', async () => {
  if (busy || current()?.kind !== 'note' || !$('locked-note').hidden) return;
  $('note-menu').open = false;
  if (unlocked && !confirm('Save an unencrypted Markdown copy of this note in Files?')) return;
  const title = $('title').value.trim();
  if (!title) {
    message('Enter a title before saving this note as a file.', true);
    $('title').focus();
    return;
  }
  const name = filesName(title.replace(/\.md$/i, ''), '.md');
  const body = new Blob([$('text').value], { type: 'application/octet-stream' });
  setBusy(true);
  message('Saving Markdown file…');
  try {
    const stored = await uploadNotebookFile(name, body);
    message(`Saved “${stored.name}” in Files.`);
  } catch (error) {
    message('Could not save the note as a file: ' + error.message, true);
  } finally {
    setBusy(false);
  }
});

const exportDialog = $('export-dialog');
const exportFrame = $('export-frame');
let exportNote;
let exportTimer;
$('open-export').addEventListener('click', () => {
  if (busy || current()?.kind !== 'note' || !$('locked-note').hidden) return;
  exportNote = {
    type: 'hub-notebook-export',
    title: $('title').value.trim(),
    markdown: $('text').value,
    protected: Boolean(unlocked)
  };
  $('export-loading').textContent = 'Loading the export workspace…';
  $('export-loading').hidden = false;
  exportFrame.hidden = true;
  exportDialog.showModal();
  exportFrame.src = '/markdown-export.html?notebook=1';
  exportTimer = setTimeout(() => {
    $('export-loading').textContent = 'The export workspace is taking longer than expected. If it does not load, close it and try again.';
  }, 8000);
});
window.addEventListener('message', event => {
  if (!exportDialog.open || !exportNote || event.origin !== location.origin ||
      event.source !== exportFrame.contentWindow || event.data?.type !== 'hub-export-ready') return;
  event.source.postMessage(exportNote, location.origin);
  clearTimeout(exportTimer);
  $('export-loading').hidden = true;
  exportFrame.hidden = false;
});
$('close-export').addEventListener('click', () => exportDialog.close());
exportDialog.addEventListener('close', () => {
  clearTimeout(exportTimer);
  exportNote = null;
  exportFrame.removeAttribute('src');
  $('open-export').focus();
});

$('save').addEventListener('click', () => saveItem());
$('remove').addEventListener('click', () => {
  if (busy) return;
  $('note-menu').open = false;
  const item = current();
  if (state.items.some(entry => entry.parent === item.id)) {
    message('Move or delete the items inside this folder first.', true);
    return;
  }
  if (confirm(`Delete “${item.title}”?`)) {
    commit(state.items.filter(entry => entry.id !== item.id), item.parent);
  }
});
for (const mode of ['write', 'preview', 'live']) {
  $(mode + '-mode').addEventListener('click', () => setMode(mode));
}
for (const id of fields) {
  $(id).addEventListener('input', markDirty);
  $(id).addEventListener('compositionstart', () => {
    composing = true;
    clearTimeout(autosaveTimer);
  });
  $(id).addEventListener('compositionend', () => {
    composing = false;
    markDirty();
    if (id === 'text') scheduleLivePreview();
  });
}
noteText.addEventListener('input', scheduleLivePreview);
$('notes-toggle').addEventListener('click', () => {
  setNotesList($('tree').hidden);
});
compactNotebook.addEventListener('change', () => setNotesList(!compactNotebook.matches));
setNotesList(!compactNotebook.matches);
$('folder-path').addEventListener('click', () => {
  const item = current();
  const picker = $('folder-picker');
  const select = $('parent');
  select.replaceChildren(new Option('Notebook root', ''));
  const options = state.items.filter(folder =>
    folder.kind === 'folder' && folder.id !== item.id && !isDescendant(folder, item.id)
  ).map(folder => ({ id: folder.id, label: folderName(folder.id) }));
  for (const folder of options.sort((a, b) => a.label.localeCompare(b.label))) {
    select.add(new Option(folder.label, folder.id));
  }
  select.value = draftParent || '';
  picker.returnValue = '';
  picker.showModal();
});
$('folder-picker').addEventListener('close', event => {
  if (event.currentTarget.returnValue !== 'apply') return;
  draftParent = $('parent').value || null;
  updateHeader(current());
  markDirty();
});
$('note-details').addEventListener('click', () => {
  $('note-menu').open = false;
  const value = current().createdAt;
  $('created').textContent = value ? 'Created ' + formatDate(value, true) : 'No creation date recorded.';
  $('details').showModal();
});
const protectionDialog = $('protection-dialog');
let protectionAction;

function openProtection(action) {
  if (busy) return;
  protectionAction = action;
  const protect = action === 'protect';
  $('note-menu').open = false;
  $('protection-form').reset();
  $('protection-error').textContent = '';
  $('protection-repeat-label').hidden = !protect;
  $('protection-help').hidden = !protect;
  $('attachment-protection-help').hidden = !protect || !notebookImage.test($('text').value);
  $('protection-repeat').required = protect;
  $('protection-password').autocomplete = protect ? 'new-password' : 'current-password';
  const label = protect ? 'Protect note' : 'Unlock note';
  $('protection-heading').textContent = label;
  $('protection-submit').textContent = label;
  protectionDialog.showModal();
  $('protection-password').focus();
}

$('protect-note').addEventListener('click', () => openProtection('protect'));
$('unlock-note').addEventListener('click', () => openProtection('unlock'));
$('lock-note').addEventListener('click', async () => {
  if (!await finishEdits() || !unlocked) return;
  unlocked = null;
  showSelection();
  $('unlock-note').focus();
});
$('protection-cancel').addEventListener('click', () => protectionDialog.close());
protectionDialog.addEventListener('cancel', event => {
  if (busy) event.preventDefault();
});
protectionDialog.addEventListener('close', () => $('protection-form').reset());
$('protection-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const error = $('protection-error');
  if (!globalThis.crypto?.subtle) {
    error.textContent = 'Note protection requires an HTTPS connection.';
    return;
  }
  const password = $('protection-password').value;
  const protect = protectionAction === 'protect';
  if (protect && (password.length < 12 || password !== $('protection-repeat').value)) {
    error.textContent = 'Use at least 12 characters and enter the same password twice.';
    return;
  }
  if (protect && !$('title').value.trim()) {
    error.textContent = 'Enter a note title before protecting it.';
    return;
  }
  $('protection-form').reset();
  error.textContent = '';
  let focusTarget;
  $('protection-submit').disabled = true;
  $('protection-cancel').disabled = true;
  setBusy(true);
  try {
    const item = current();
    if (protect) {
      const items = structuredClone(state.items);
      const copy = items.find(entry => entry.id === item.id);
      copy.title = $('title').value.trim();
      copy.text = $('text').value;
      copy.parent = draftParent;
      const salt = crypto.getRandomValues(new Uint8Array(16));
      await protectContent(copy, await deriveNoteKey(password, salt), salt);
      if (!await commit(items, item.id)) {
        error.textContent = $('status').textContent;
        return;
      }
    } else {
      unlocked = await unlockContent(item, password);
      showSelection();
      message('');
    }
    protectionDialog.close();
    focusTarget = protect ? 'unlock-note' : 'text';
  } catch {
    error.textContent = protect ? 'Could not encrypt this note.' : 'Could not unlock this note. Check your password.';
  } finally {
    setBusy(false);
    $('protection-submit').disabled = false;
    $('protection-cancel').disabled = false;
    if (focusTarget) $(focusTarget).focus();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && dirty) saveItem({ automatic: true });
});
window.addEventListener('online', () => {
  if (dirty) scheduleAutosave();
});
window.addEventListener('pagehide', () => {
  if (unlocked) {
    unlocked = null;
    showSelection();
  }
});

const macShortcuts = /Mac|iPhone|iPad/.test(navigator.platform);
const timestampButton = $('insert-timestamp');
timestampButton.title = `Insert date and time (${macShortcuts ? '⌘⇧Enter' : 'Ctrl+Shift+Enter'})`;
timestampButton.setAttribute('aria-keyshortcuts', `${macShortcuts ? 'Meta' : 'Control'}+Shift+Enter`);

function insertEditorText(text) {
  noteText.focus({ preventScroll: true });
  noteText.setRangeText(text, noteText.selectionStart, noteText.selectionEnd, 'end');
  markDirty();
  scheduleLivePreview();
}

function insertTimestamp() {
  insertEditorText(formatDate(new Date(), true));
}

function setEditorFontSize(size) {
  editorFontSize = Math.min(40, Math.max(defaultFontSize, Math.round(size)));
  noteText.style.setProperty('--editor-font-size', editorFontSize + 'px');
  $('zoom-reset').textContent = Math.round(100 * editorFontSize / defaultFontSize) + '%';
  $('zoom-out').disabled = editorFontSize === defaultFontSize;
  $('zoom-in').disabled = editorFontSize === 40;
}

timestampButton.addEventListener('click', insertTimestamp);
$('zoom-out').addEventListener('click', () => setEditorFontSize(editorFontSize - 2));
$('zoom-reset').addEventListener('click', () => setEditorFontSize(defaultFontSize));
$('zoom-in').addEventListener('click', () => setEditorFontSize(editorFontSize + 2));
setEditorFontSize(defaultFontSize);

let allowTabExit = false;
noteText.addEventListener('blur', () => { allowTabExit = false; });
noteText.addEventListener('keydown', event => {
  if (event.isComposing || event.defaultPrevented) return;
  const exit = allowTabExit;
  allowTabExit = event.key === 'Escape';
  if (event.key === 'Tab' && !exit && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    insertEditorText('    ');
  }
  if (!(macShortcuts ? event.metaKey : event.ctrlKey) || event.altKey || event.getModifierState('AltGraph')) return;
  if (event.key === 'Enter' && event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) insertTimestamp();
  } else if (['+', '=', '-', '0'].includes(event.key)) {
    event.preventDefault();
    const delta = event.key === '-' ? -2 : 2;
    setEditorFontSize(event.key === '0' ? defaultFontSize : editorFontSize + delta);
  }
});

noteText.addEventListener('wheel', event => {
  if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
  event.preventDefault();
  setEditorFontSize(editorFontSize - Math.sign(event.deltaY) * 2);
}, { passive: false });

let pinch;
function touchDistance(touches) {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}
noteText.addEventListener('touchstart', event => {
  if (event.touches.length === 2) {
    pinch = { distance: touchDistance(event.touches), fontSize: editorFontSize };
  }
}, { passive: true });
noteText.addEventListener('touchmove', event => {
  if (!pinch?.distance || event.touches.length !== 2) return;
  if (event.cancelable) event.preventDefault();
  setEditorFontSize(pinch.fontSize * touchDistance(event.touches) / pinch.distance);
}, { passive: false });
for (const type of ['touchend', 'touchcancel']) {
  noteText.addEventListener(type, () => { pinch = null; }, { passive: true });
}

const shortcuts = [
  { id: 'save', action: 'Save note', key: 'S', alt: false, run: saveItem },
  { id: 'write', action: 'Write mode', key: 'W', alt: true, run: () => {
    setMode('write');
    $('text').focus();
  } },
  { id: 'preview', action: 'Preview mode', key: 'P', alt: true, run: () => {
    setMode('preview');
    $('preview').focus();
  } }
];

for (const { id, action, key, alt } of shortcuts) {
  const hint = macShortcuts ? `⌘${alt ? '⌥' : ''}${key}` : `Ctrl+${alt ? 'Alt+' : ''}${key}`;
  const control = $(alt ? id + '-mode' : id);
  control.title = `${action} (${hint})`;
  control.setAttribute('aria-keyshortcuts', `${macShortcuts ? 'Meta' : 'Control'}+${alt ? 'Alt+' : ''}${key}`);
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || editor.hidden || document.querySelector('dialog[open]')) return;
  const command = macShortcuts ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!command || event.shiftKey || event.getModifierState('AltGraph')) return;
  const shortcut = shortcuts.find(({ key, alt }) => event.code === 'Key' + key && event.altKey === alt);
  if (!shortcut || !$('locked-note').hidden || (shortcut.alt && $('note-fields').hidden)) return;
  event.preventDefault();
  if (!event.repeat && !busy) shortcut.run();
});

window.addEventListener('beforeunload', event => {
  if (dirty || busy) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function load() {
  try {
    const response = await fetch('/internal/notebook');
    if (!response.ok) throw new Error();
    state = await response.json();
    const requested = new URLSearchParams(location.search).get('note');
    const requestedItem = state.items.find(item => item.id === requested && item.kind !== 'reminder');
    const latest = state.items.filter(item => item.kind === 'note')
      .sort((a, b) => (b.editedAt || '').localeCompare(a.editedAt || ''))[0];
    selected = (requestedItem || latest)?.id;
    revealSelection();
    showSelection();
    setBusy(false);
  } catch {
    $('empty-status').textContent = 'Could not load your notebook. Reload to try again.';
  }
}
load();
