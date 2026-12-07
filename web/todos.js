(() => {
  const $ = id => document.getElementById(id);
  const base = '/internal/todos';
  let tasks = [];
  let editing = null;
  let busy = false;

  function showStatus(message, error = false) {
    $('todo-status').textContent = message;
    $('todo-status').classList.toggle('error', error);
  }

  function button(label, callback) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = label;
    control.addEventListener('click', callback);
    return control;
  }

  function select(task) {
    editing = task;
    $('todo-title').value = task?.title ?? '';
    $('todo-notes').value = task?.notes ?? '';
    $('save-task').textContent = task ? 'Save task' : 'Add task';
    $('cancel-task').hidden = !task;
    if (task) $('todo-title').focus();
  }

  function draw() {
    $('open-list').replaceChildren();
    $('done-list').replaceChildren();
    const sorted = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    for (const task of sorted) {
      const row = document.createElement('li');
      if (task.id) row.id = 'task-' + task.id;
      const complete = document.createElement('input');
      complete.type = 'checkbox';
      complete.checked = task.done;
      complete.setAttribute('aria-label', (task.done ? 'Reopen ' : 'Complete ') + task.title);
      complete.addEventListener('change', () => {
        const done = complete.checked;
        complete.checked = task.done;
        write(task, 'PUT', { done });
      });

      const text = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = task.title;
      text.append(title);
      if (task.notes) {
        const notes = document.createElement('p');
        notes.className = 'notes';
        notes.textContent = task.notes;
        text.append(notes);
      }

      const menu = document.createElement('details');
      menu.className = 'app-actions row-menu';
      menu.name = 'tasks-actions';
      const trigger = document.createElement('summary');
      trigger.textContent = '⋯';
      trigger.setAttribute('aria-label', 'Actions for ' + task.title);
      const actions = document.createElement('div');
      actions.className = 'app-menu';
      menu.append(trigger, actions);
      const edit = button('Edit', () => { menu.open = false; select(task); });
      edit.setAttribute('aria-label', 'Edit ' + task.title);
      const remove = button('Delete', () => {
        if (confirm(`Delete “${task.title}”?`)) write(task, 'DELETE');
      });
      remove.className = 'danger';
      remove.setAttribute('aria-label', 'Delete ' + task.title);
      actions.append(edit, remove);
      const target = document.createElement('label');
      target.className = 'completion-target';
      target.append(complete);
      row.append(target, text, menu);
      $(task.done ? 'done-list' : 'open-list').append(row);
    }
    $('todo-empty').hidden = tasks.some(task => !task.done);
    $('todo-done').hidden = !tasks.some(task => task.done);
  }

  async function request(url, method = 'GET', payload) {
    const response = await fetch(url, {
      method,
      ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {})
    });
    if (response.status === 401) throw new Error('Sign in again to access your tasks.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update tasks.');
    return result;
  }

  async function write(task, method, payload, reset = false) {
    if (busy) return;
    busy = true;
    $('todo-controls').disabled = true;
    showStatus('Saving…');
    try {
      const result = await request(base + (task ? '/' + encodeURIComponent(task.id) : ''), method, payload);
      if (task) tasks = tasks.filter(item => item.id !== task.id);
      if (method !== 'DELETE') tasks.push(result);
      if (reset || (method === 'DELETE' && editing?.id === task.id)) select(null);
      draw();
      showStatus(method === 'DELETE' ? 'Task deleted.' : 'Saved.');
    } catch (error) {
      showStatus(error.message, true);
    } finally {
      busy = false;
      $('todo-controls').disabled = false;
    }
  }

  $('todo-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = $('todo-title').value.trim();
    if (!title) {
      showStatus('Enter a task title.', true);
      $('todo-title').focus();
      return;
    }
    const notes = $('todo-notes').value;
    const payload = {};
    if (!editing || title !== editing.title) payload.title = title;
    if (!editing || notes !== editing.notes) payload.notes = notes;
    write(editing, editing ? 'PUT' : 'POST', payload, true);
  });
  $('cancel-task').addEventListener('click', () => select(null));

  async function load() {
    try {
      tasks = await request(base);
      draw();
      const target = document.getElementById(location.hash.slice(1));
      if (target?.matches('li[id^="task-"]')) {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'center' });
      }
      showStatus('');
      $('todo-controls').disabled = false;
    } catch (error) {
      showStatus(error.message, true);
    }
  }

  load();
})();
