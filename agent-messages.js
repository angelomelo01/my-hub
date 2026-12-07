(() => {
  if (window !== window.top || location.pathname.startsWith('/pages/')) return;
  const feedback = document.getElementById('hub-feedback')?.shadowRoot?.getElementById('toggle');
  if (!feedback) return;

  let launcher = document.querySelector('my-hub-workspace')?.shadowRoot?.getElementById('agent-launch');
  if (launcher) {
    launcher.hidden = false;
  } else {
    launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.textContent = 'Ask an agent';
    launcher.setAttribute('aria-haspopup', 'dialog');
    launcher.style.marginInlineEnd = '6px';
    feedback.before(launcher);
  }

  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  document.body.append(host);
  root.innerHTML = `
    <style>
      * {box-sizing:border-box}
      [hidden] {display:none!important}
      dialog {width:min(42rem,calc(100% - 24px));max-height:calc(100dvh - 24px);margin:auto;padding:clamp(16px,4vw,28px);
        overflow:auto;overscroll-behavior:contain;border:1px solid var(--qt-control-line,#bcc9d0);border-radius:12px;
        background:var(--qt-surface,Canvas);color:var(--qt-ink,CanvasText);font:15px/1.5 system-ui,sans-serif;
        box-shadow:0 16px 48px #09152533}
      dialog::backdrop {background:#0f172a80}
      header,nav,.actions,.attachments li,.record-meta {display:flex;align-items:center;gap:8px}
      header {justify-content:space-between}
      h2 {margin:0;font-size:23px;letter-spacing:-.02em}
      nav {margin:12px 0 20px;border-bottom:1px solid var(--qt-line,#dce3e8)}
      button {min-height:44px;padding:0 12px;border:1px solid var(--qt-control-line,#bcc9d0);border-radius:8px;
        background:var(--qt-surface,Canvas);color:inherit;cursor:pointer;font:inherit}
      button:hover:not(:disabled) {background:var(--qt-hover,#edf2f4)}
      button:disabled {opacity:.6;cursor:default}
      button:focus-visible,textarea:focus-visible {outline:2px solid var(--qt-accent,#0f766e);outline-offset:2px}
      #close {min-width:44px;font-size:22px;border-color:transparent}
      nav button {border:0;border-bottom:2px solid transparent;border-radius:0}
      nav button[aria-pressed=true] {border-bottom-color:var(--qt-accent,#0f766e);font-weight:650}
      fieldset {min-width:0;margin:0;padding:0;border:0}
      label {display:block;margin-bottom:6px;font-weight:600}
      textarea {display:block;width:100%;min-height:min(12rem,28dvh);padding:10px 12px;resize:vertical;
        border:1px solid var(--qt-control-line,#bcc9d0);border-radius:8px;background:var(--qt-surface,Canvas);color:inherit;font:16px/1.5 system-ui,sans-serif}
      .actions {justify-content:space-between;flex-wrap:wrap;margin-top:14px}
      button.primary {background:#0f766e;color:white;border-color:#0f766e;font-weight:650}
      button.primary:hover:not(:disabled) {background:#115e59}
      ul {list-style:none;margin:0;padding:0}
      .attachments {margin-top:12px}
      .attachments li {justify-content:space-between;padding:4px 0;border-bottom:1px solid var(--qt-line,#dce3e8)}
      .attachment-name,.text,.result {overflow-wrap:anywhere}
      .text,.result {white-space:pre-wrap;margin:5px 0 0}
      .records li {padding:12px 0;border-bottom:1px solid var(--qt-line,#dce3e8)}
      .record-meta {flex-wrap:wrap;justify-content:space-between}
      time,.history-actions,[role=status],.hint {font-size:14px;color:var(--qt-muted,#526172)}
      [role=status] {margin:10px 0 0}
      [role=status]:empty {display:none}
      [data-error] {color:light-dark(#9f2440,#ffb3c4)}
      .history-actions {display:flex;justify-content:flex-end;margin-bottom:4px}
      #more {margin-top:12px}
      .hint {margin:6px 0 0}
    </style>
    <dialog aria-labelledby="heading">
      <header><h2 id="heading">Ask an agent</h2><button id="close" type="button" aria-label="Close Ask an agent">×</button></header>
      <nav aria-label="Agent Messages">
        <button id="compose-tab" type="button" aria-pressed="true" aria-controls="compose">Compose</button>
        <button id="sent-tab" type="button" aria-pressed="false" aria-controls="sent">Sent</button>
      </nav>
      <section id="compose" aria-label="Compose message">
        <form>
          <fieldset>
            <label for="message">Message</label>
            <textarea id="message" rows="8" maxlength="30000" required autofocus></textarea>
            <p class="hint">Attach files or paste images here.</p>
            <ul class="attachments" id="attachments" aria-label="Attachments" hidden></ul>
            <div class="actions">
              <button id="attach" type="button">Attach files</button>
              <input id="picker" type="file" multiple hidden>
              <button class="primary" type="submit">Send to agent</button>
            </div>
          </fieldset>
        </form>
        <p id="compose-status" role="status"></p>
      </section>
      <section id="sent" aria-label="Sent messages" hidden>
        <div class="history-actions"><button id="refresh" type="button">Refresh</button></div>
        <p id="history-status" role="status"></p>
        <ul class="records" id="records" aria-label="Sent messages"></ul>
        <button id="more" type="button" hidden>Load older messages</button>
      </section>
    </dialog>`;

  const $ = id => root.getElementById(id);
  const dialog = root.querySelector('dialog');
  const form = root.querySelector('form');
  const fields = root.querySelector('fieldset');
  const note = $('message');
  const attachments = $('attachments');
  const picker = $('picker');
  const records = $('records');
  const more = $('more');
  const maxBytes = 25 * 1024 * 1024;
  const historyPageSize = 20;
  const statuses = new Map([['pending', 'Pending'], ['in-progress', 'In progress'], ['done', 'Done'], ['needs-input', 'Needs input']]);
  let files = [];
  let discarded = [];
  let draftId;
  let sending = false;
  let pointerOnBackdrop = false;
  let historyRequest;
  let historyOffset = 0;

  function status(id, text, error = false) {
    const line = $(id);
    line.textContent = text;
    line.toggleAttribute('data-error', error);
  }

  function showView(view) {
    const compose = view === 'compose';
    $('compose').hidden = !compose;
    $('sent').hidden = compose;
    $('compose-tab').setAttribute('aria-pressed', String(compose));
    $('sent-tab').setAttribute('aria-pressed', String(!compose));
    dialog.scrollTop = 0;
    if (compose && !sending) note.focus({ preventScroll: true });
  }

  launcher.addEventListener('click', () => {
    if (dialog.open) return;
    showView('compose');
    dialog.showModal();
  });
  $('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('pointerdown', event => { pointerOnBackdrop = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (pointerOnBackdrop && event.target === dialog) {
      const { top, right, bottom, left } = dialog.getBoundingClientRect();
      if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) dialog.close();
    }
    pointerOnBackdrop = false;
  });
  dialog.addEventListener('close', () => launcher.focus({ preventScroll: true }));
  $('compose-tab').addEventListener('click', () => showView('compose'));
  $('sent-tab').addEventListener('click', () => {
    showView('sent');
    loadHistory();
  });

  function drawAttachments() {
    attachments.hidden = files.length === 0;
    attachments.replaceChildren(...files.map(entry => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'attachment-name';
      name.textContent = entry.name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + entry.name);
      remove.addEventListener('click', () => {
        if (draftId) discarded.push(entry.id);
        files = files.filter(candidate => candidate !== entry);
        drawAttachments();
        $('attach').focus();
      });
      row.append(name, remove);
      return row;
    }));
  }

  function attach(selection) {
    const skipped = [];
    for (const file of selection) {
      const id = crypto.randomUUID();
      const subtype = file.type.split('/')[1]?.split('+')[0];
      const name = file.name || `Pasted image.${/^[a-z0-9]+$/.test(subtype) ? subtype : 'png'}`;
      if (file.size > maxBytes) skipped.push(name);
      else files.push({ id, name, file });
    }
    drawAttachments();
    status('compose-status', skipped.length ? 'Files can be up to 25 MiB. Skipped: ' + skipped.join(', ') : '', skipped.length > 0);
  }

  $('attach').addEventListener('click', () => picker.click());
  picker.addEventListener('change', () => {
    if (!sending) attach(picker.files);
    picker.value = '';
  });
  dialog.addEventListener('paste', event => {
    if (sending || $('compose').hidden || !event.clipboardData) return;
    const data = event.clipboardData;
    const selection = Array.from(data.files);
    const images = (selection.length ? selection : Array.from(data.items, item => item.getAsFile()).filter(Boolean))
      .filter(file => file.type.startsWith('image/'));
    if (!images.length) return;
    event.preventDefault();
    attach(images);
  });

  async function request(path, options) {
    const response = await fetch(path, options);
    const data = await response.json().catch(() => null);
    if (response.status === 401) throw Error('Sign in again to use Agent Messages.');
    if (!response.ok || !data) throw Error(data?.error || 'Agent Messages is temporarily unavailable.');
    return data;
  }

  function historyRow(message) {
    const row = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'record-meta';
    const date = document.createElement('time');
    date.dateTime = message.createdAt;
    date.textContent = new Date(message.createdAt).toLocaleString();
    const state = document.createElement('strong');
    state.textContent = statuses.get(message.status) || 'Unknown status';
    meta.append(date, state);
    const text = document.createElement('p');
    text.className = 'text';
    text.textContent = message.text;
    row.append(meta, text);
    if (message.result) {
      const result = document.createElement('p');
      result.className = 'result';
      const label = document.createElement('strong');
      label.textContent = 'Agent: ';
      result.append(label, message.result);
      row.append(result);
    }
    return row;
  }

  async function loadHistory({ append = false, sent = false } = {}) {
    historyRequest?.abort();
    const controller = new AbortController();
    historyRequest = controller;
    more.disabled = true;
    const offset = append ? historyOffset : 0;
    status('history-status', sent ? 'Message sent.' : 'Loading messages…');
    try {
      const data = await request(`/internal/collections/agent-messages/records?sort=-createdAt&limit=${historyPageSize}&offset=${offset}`,
        { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!append) records.replaceChildren();
      records.append(...data.records.map(historyRow));
      historyOffset = offset + data.records.length;
      more.hidden = historyOffset >= data.total;
      status('history-status', sent ? 'Message sent.' : data.total ? '' : 'No messages sent yet.');
    } catch (error) {
      if (!controller.signal.aborted) status('history-status', (sent ? 'Message sent. ' : '') + error.message, true);
    } finally {
      if (historyRequest === controller) more.disabled = false;
    }
  }

  $('refresh').addEventListener('click', () => loadHistory());
  more.addEventListener('click', () => loadHistory({ append: true }));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending) return;
    const text = note.value.trim();
    if (!text) {
      status('compose-status', 'Enter a message for the agent.', true);
      note.focus();
      return;
    }
    draftId ||= crypto.randomUUID();
    const endpoint = '/internal/agent-messages/' + draftId;
    const body = JSON.stringify({text, page: location.pathname, pageTitle: document.title, attachments: files.map(entry => entry.id)});
    sending = true;
    fields.disabled = true;
    try {
      for (const id of discarded) await request(endpoint + '/attachments/' + id, {method: 'DELETE'});
      discarded = [];
      for (const [index, entry] of files.entries()) {
        status('compose-status', `Uploading ${index + 1} of ${files.length}: ${entry.name}`);
        await request(endpoint + '/attachments/' + entry.id, {
          method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(entry.name) }, body: entry.file
        });
      }
      status('compose-status', 'Sending message…');
      await request(endpoint, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body});
      draftId = null;
      files = [];
      form.reset();
      drawAttachments();
      status('compose-status', 'Message sent.');
      if (dialog.open) {
        showView('sent');
        $('sent-tab').focus();
        loadHistory({ sent: true });
      }
    } catch (error) {
      status('compose-status', error.message, true);
    } finally {
      sending = false;
      fields.disabled = false;
    }
  });
})();
