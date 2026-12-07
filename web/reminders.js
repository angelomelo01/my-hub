(() => {
  const $ = id => document.getElementById(id);
  let state;
  let editing = null;
  let saving = false;

  function showStatus(message, error = false) {
    $('status').textContent = message;
    $('status').classList.toggle('error', error);
  }

  function syncRepeat() {
    const enabled = Boolean($('repeat-unit').value);
    $('repeat-options').hidden = !enabled;
    $('repeat-every').disabled = !enabled;
    $('repeat-every').required = enabled;
  }

  function button(label, action) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    if (label === 'Delete') node.className = 'danger';
    node.addEventListener('click', action);
    return node;
  }

  function resetForm() {
    editing = null;
    $('reminder-form').reset();
    syncRepeat();
    $('save').textContent = 'Add reminder';
    $('cancel').hidden = true;
  }

  function entries(items) {
    return items.flatMap(item => {
      if (item.kind === 'reminder') {
        return [{ id: item.id, title: item.title, due: item.due, done: item.done, repeat: item.repeat, reminderId: item.id }];
      }
      if (item.kind !== 'note') return [];
      return item.reminders.map((reminder, index) => ({
        id: item.id, index, note: item.title, title: reminder.label,
        due: reminder.due, done: reminder.done, repeat: reminder.repeat, reminderId: reminder.id
      }));
    }).sort((a, b) => a.due.localeCompare(b.due));
  }

  function localInput(date) {
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  function edit(entry) {
    editing = entry;
    $('label').value = entry.title;
    const date = new Date(entry.due);
    $('due').value = localInput(date);
    $('repeat-unit').value = entry.repeat?.unit || '';
    $('repeat-every').value = entry.repeat?.every || 1;
    syncRepeat();
    $('save').textContent = 'Save reminder';
    $('cancel').hidden = false;
    $('label').focus();
  }

  function draw() {
    $('open').replaceChildren();
    $('done').replaceChildren();
    for (const entry of entries(state.items)) {
      const row = document.createElement('li');
      if (entry.reminderId) row.id = 'reminder-' + entry.reminderId;
      const info = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = entry.title;
      const date = document.createElement('time');
      date.dateTime = entry.due;
      date.textContent = new Date(entry.due).toLocaleString();
      info.append(title, date);
      if (entry.repeat) {
        const meta = document.createElement('div');
        meta.className = 'repeat-meta';
        const { every, unit } = entry.repeat;
        meta.textContent = 'Every ' + every + ' ' + (every === 1 ? unit.slice(0, -1) : unit);
        info.append(meta);
      }
      if (entry.note) {
        const link = document.createElement('a');
        link.href = 'notebook.html?note=' + encodeURIComponent(entry.id);
        link.textContent = entry.note;
        info.append(link);
      }
      date.toggleAttribute('data-overdue', !entry.done && Date.parse(entry.due) < Date.now());
      const complete = document.createElement('input');
      complete.type = 'checkbox';
      complete.checked = entry.done;
      complete.setAttribute('aria-label', (entry.repeat ? 'Complete occurrence of ' : entry.done ? 'Reopen ' : 'Complete ') + entry.title);
      complete.addEventListener('change', () => {
        const done = complete.checked;
        complete.checked = entry.done;
        if (entry.repeat) completeOccurrence(entry);
        else change(entry, { done });
      });
      const actions = document.createElement('details');
      actions.className = 'app-actions row-menu';
      actions.name = 'reminders-actions';
      const summary = document.createElement('summary');
      summary.textContent = '⋯';
      summary.setAttribute('aria-label', 'Actions for ' + entry.title);
      const menu = document.createElement('div');
      menu.className = 'app-menu';
      menu.append(
        button('Edit', () => { actions.open = false; edit(entry); }),
        button('Delete', () => {
          actions.open = false;
          if (confirm(`Delete “${entry.title}”?`)) change(entry, null);
        })
      );
      actions.append(summary, menu);
      const target = document.createElement('label');
      target.className = 'completion-target';
      target.append(complete);
      row.append(target, info, actions);
      $(entry.done ? 'done' : 'open').append(row);
    }
    $('empty').hidden = $('open').children.length > 0;
    $('completed').hidden = $('done').children.length === 0;
  }

  async function completeOccurrence(entry) {
    if (saving) return;
    saving = true;
    $('controls').disabled = true;
    try {
      const response = await fetch('/internal/reminders/' + encodeURIComponent(entry.reminderId) + '/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dueAt: entry.due })
      });
      const updated = await response.json();
      if (response.status === 409) {
        await load();
        throw new Error('The reminder changed. Check its next due time.');
      }
      if (!response.ok) throw new Error(updated.error || 'Could not complete this occurrence.');
      if (!await load()) throw new Error('Occurrence completed. Reload to see the next due time.');
      if (editing?.reminderId === entry.reminderId) resetForm();
      showStatus('Next due ' + new Date(updated.dueAt).toLocaleString() + '.');
    } catch (error) {
      showStatus(error.message, true);
    } finally {
      saving = false;
      $('controls').disabled = false;
    }
  }

  async function save(items, clearForm) {
    if (saving) return;
    saving = true;
    $('controls').disabled = true;
    showStatus('Saving…');
    try {
      const response = await fetch('/internal/notebook', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: state.revision, items })
      });
      if (response.status === 409) throw new Error('The workspace changed in another tab. Reload before saving.');
      if (!response.ok) throw new Error('Could not save the reminder.');
      state = { revision: (await response.json()).revision, items };
      if (clearForm) resetForm();
      draw();
      showStatus('Saved.');
    } catch (error) {
      showStatus(error.message, true);
    } finally {
      saving = false;
      $('controls').disabled = false;
    }
  }

  function change(entry, changes, fromForm = false) {
    const items = structuredClone(state.items);
    const index = items.findIndex(item => item.id === entry.id);
    const item = items[index];
    if (entry.note) {
      if (changes) {
        const reminder = item.reminders[entry.index];
        const { title, ...rest } = changes;
        Object.assign(reminder, rest);
        if (title !== undefined) reminder.label = title;
      } else {
        item.reminders.splice(entry.index, 1);
      }
    } else if (changes) {
      Object.assign(item, changes);
    } else {
      items.splice(index, 1);
    }
    const sameItem = entry.id === editing?.id;
    const removedEdited = !changes && sameItem && entry.index === editing.index;
    const shiftIndex = !changes && sameItem && entry.index < editing.index;
    save(items, fromForm || removedEdited).then(() => {
      if (shiftIndex && state.items === items) editing.index--;
    });
  }

  $('cancel').addEventListener('click', resetForm);
  $('repeat-unit').addEventListener('change', syncRepeat);
  syncRepeat();
  $('reminder-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = $('label').value.trim();
    const date = new Date($('due').value);
    if (!title || !Number.isFinite(date.getTime())) {
      showStatus('Enter a reminder and a valid due date.', true);
      return;
    }
    const due = editing && $('due').value === localInput(new Date(editing.due))
      ? editing.due : date.toISOString();
    const unit = $('repeat-unit').value;
    const repeat = unit ? { every: Number($('repeat-every').value), unit } : null;
    if (editing) change(editing, { title, due, repeat, ...(repeat ? { done: false } : {}) }, true);
    else save([...state.items, { id: crypto.randomUUID(), kind: 'reminder', parent: null, title, due, done: false, repeat }], true);
  });

  async function load() {
    try {
      const response = await fetch('/internal/notebook');
      if (!response.ok) throw new Error();
      state = await response.json();
      draw();
      const target = document.getElementById(location.hash.slice(1));
      if (target?.matches('li[id^="reminder-"]')) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      }
      $('controls').disabled = false;
      showStatus('');
      return true;
    } catch {
      showStatus('Could not load reminders. Reload to try again.', true);
      return false;
    }
  }

  async function configureNotifications() {
    const toggle = $('push-toggle');
    const test = $('push-test');
    const status = $('push-status');
    const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (appleMobile && !installed) {
      status.textContent = 'On iPhone or iPad, add My Hub to the Home Screen, then open it there to enable alerts.';
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      status.textContent = 'Push notifications are unavailable in this browser.';
      return;
    }
    if (Notification.permission === 'denied') {
      status.textContent = 'Notifications are blocked. Allow them in your device or browser settings.';
      return;
    }

    async function pushRequest(suffix = '', method = 'GET', body) {
      const response = await fetch('/internal/push' + suffix, {
        method,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})
      });
      if (response.status === 401) throw new Error('Sign in again to manage notifications.');
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
      return data;
    }

    try {
      const { publicKey } = await pushRequest();
      if (!publicKey) {
        status.textContent = 'Push notifications have not been enabled on this hub.';
        return;
      }
      const registration = await window.myHubServiceWorker || await navigator.serviceWorker.getRegistration('/');
      if (!registration) {
        status.textContent = 'The app is still installing. Refresh this page and try again.';
        return;
      }
      let timer;
      const active = registration.active ? registration : await Promise.race([
        navigator.serviceWorker.ready,
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 12000); })
      ]).finally(() => clearTimeout(timer));
      if (!active) {
        status.textContent = 'The app worker could not start. Refresh this page and try again.';
        return;
      }
      const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(publicKey.length / 4) * 4, '=');
      const key = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      let subscription = await active.pushManager.getSubscription();
      const subscriptionKey = subscription?.options?.applicationServerKey;
      if (subscriptionKey && (subscriptionKey.byteLength !== key.length
          || new Uint8Array(subscriptionKey).some((byte, index) => byte !== key[index]))) {
        await subscription.unsubscribe();
        subscription = null;
      }
      if (subscription) {
        await pushRequest('', 'POST', subscription.toJSON());
        status.textContent = 'Due-reminder notifications are enabled on this device.';
      }

      function sync() {
        toggle.disabled = Notification.permission === 'denied';
        toggle.textContent = subscription ? 'Disable notifications' : 'Enable notifications';
        test.hidden = !subscription;
        test.disabled = false;
      }

      toggle.addEventListener('click', async () => {
        toggle.disabled = test.disabled = true;
        let created = null;
        try {
          if (subscription) {
            const old = subscription;
            await old.unsubscribe();
            subscription = null;
            await pushRequest('', 'DELETE', { endpoint: old.endpoint });
            status.textContent = 'Notifications are off on this device.';
          } else {
            // Call subscribe directly from the click so iOS can show its permission prompt.
            created = await active.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
            await pushRequest('', 'POST', created.toJSON());
            subscription = created;
            status.textContent = 'Due-reminder notifications are enabled on this device.';
          }
        } catch (error) {
          if (created) await created.unsubscribe().catch(() => {});
          status.textContent = Notification.permission === 'denied'
            ? 'Notifications are blocked. Allow them in your device or browser settings.'
            : error.message || 'Could not update notification settings.';
        } finally {
          sync();
        }
      });

      test.addEventListener('click', async () => {
        if (!subscription) return;
        toggle.disabled = test.disabled = true;
        try {
          await pushRequest('/test', 'POST', { endpoint: subscription.endpoint });
          status.textContent = 'Test sent. Check this device’s notifications.';
        } catch (error) {
          if (error.status === 404 || error.status === 410) {
            await subscription.unsubscribe().catch(() => {});
            subscription = null;
          }
          status.textContent = error.message || 'Could not send the test.';
        } finally {
          sync();
        }
      });

      sync();
    } catch (error) {
      status.textContent = error.message || 'Could not set up notifications.';
    }
  }

  configureNotifications();
  load();
})();
