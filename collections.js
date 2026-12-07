(() => {
  const $ = id => document.getElementById(id);
  const base = '/internal/collections';
  const name = new URLSearchParams(location.search).get('name');
  const pageSize = 25;
  const systemFields = ['id', 'createdAt', 'updatedAt'];
  const shortcutPreview = ['shortcutName', 'outcome', 'status', 'trigger', 'runAt'];
  const shortcutLabels = {shortcutName: 'Shortcut', outcome: 'Outcome', status: 'Status', trigger: 'Trigger', runAt: 'Run time'};
  const timestampFields = new Set(['createdAt', 'updatedAt', 'runAt']);
  const queryOptions = new Set(['limit', 'offset', 'sort']);
  const number = new Intl.NumberFormat();
  const dateTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
  let fields = [];
  let filters = [];
  let sort = 'createdAt';
  let offset = 0;
  let pending;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function status(text, error = false) {
    $('status').textContent = text;
    $('status').classList.toggle('error', error);
  }

  async function request(url, signal) {
    const response = await fetch(url, { signal });
    const result = await response.json().catch(() => null);
    if (response.status === 401 || response.redirected) {
      throw new Error('Sign in to the Hub again, then reload this page.');
    }
    if (!response.ok || result === null) {
      throw new Error(result?.error || 'Could not load Collections.');
    }
    return result;
  }

  function labelField(field) {
    return field === '' ? '(empty field name)' : field;
  }

  function fillFields(select, choices, selected) {
    select.replaceChildren(...choices.map(field => new Option(labelField(field), field)));
    if (choices.includes(selected)) select.value = selected;
  }

  function addFilter(field, value = '') {
    const row = node('div', undefined, 'query-row');
    const fieldLabel = node('label', 'Field');
    const select = node('select');
    select.className = 'filter-field';
    const choices = fields.filter(key => !queryOptions.has(key));
    fillFields(select, choices, field ?? choices.find(key => !systemFields.includes(key)));
    fieldLabel.append(select);

    const valueLabel = node('label', 'Equals');
    const input = node('input');
    input.className = 'filter-value';
    input.value = value;
    valueLabel.append(input);

    const remove = node('button', 'Remove', 'btn');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      row.remove();
      $('add-filter').focus();
    });
    row.append(fieldLabel, valueLabel, remove);
    $('filters').append(row);
    return select;
  }

  function showQuery() {
    $('query').hidden = false;
    $('filters').replaceChildren();
    fillFields($('sort'), fields.filter(Boolean), sort.startsWith('-') ? sort.slice(1) : sort);
    $('direction').value = sort.startsWith('-') ? '-' : '';
    for (const [field, value] of filters) addFilter(field, value);
  }

  function summary(value) {
    if (Array.isArray(value)) return 'Array (' + number.format(value.length) + ')';
    if (value !== null && typeof value === 'object') {
      return 'Object (' + number.format(Object.keys(value).length) + ' fields)';
    }
    if (value === '') return '""';
    const text = String(value);
    return text.length > 160 ? text.slice(0, 157) + '…' : text;
  }

  function showRecord(record) {
    const isRun = name === 'shortcut-runs';
    $('run-response').hidden = !isRun;
    $('record-heading').textContent = isRun ? 'Run details' : 'Record JSON';
    let metadata = record;
    if (isRun) {
      const {responseBody, ...otherFields} = record;
      if (typeof responseBody === 'string') metadata = otherFields;
      const hasBody = typeof responseBody === 'string' && responseBody !== '';
      $('run-response-body').hidden = !hasBody;
      $('run-response-body').textContent = hasBody ? responseBody : '';
      const note = !Object.hasOwn(record, 'responseBody') ? 'This run predates response logging.'
        : responseBody === null ? 'No response body was captured.'
        : responseBody === '' ? 'The response body was empty.'
        : record.truncated ? 'Showing the first 64 KiB of the response.' : '';
      $('run-response-note').hidden = !note;
      $('run-response-note').textContent = note;
    }
    $('json').textContent = JSON.stringify(metadata, null, 2);
    $('record').showModal();
  }

  function previewFields() {
    const limit = 5;
    if (fields.length <= limit) return fields;
    const preferred = name === 'shortcut-runs' ? shortcutPreview : ['name', 'title', 'label'];
    const ordered = new Set(preferred.filter(field => fields.includes(field)));
    for (const field of fields) if (!systemFields.includes(field)) ordered.add(field);
    for (const field of systemFields) ordered.add(field);
    return [...ordered].slice(0, limit);
  }

  function previewValue(record, field) {
    if (!Object.hasOwn(record, field)) return node('span', '—', 'record-preview');
    const value = record[field];
    if (timestampFields.has(field) && typeof value === 'string'
        && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value))) {
      const time = node('time', dateTime.format(new Date(value)), 'record-preview');
      time.dateTime = value;
      time.title = value;
      return time;
    }
    return node('span', summary(value), 'record-preview');
  }

  function previewLabel(field) {
    return name === 'shortcut-runs' && Object.hasOwn(shortcutLabels, field) ? shortcutLabels[field] : labelField(field);
  }

  function renderRecords(records) {
    const preview = previewFields();
    const columns = $('columns');
    columns.replaceChildren(...preview.map(field => {
      const label = previewLabel(field);
      const header = node('th');
      header.scope = 'col';
      header.title = label;
      header.append(node('span', label, 'record-preview'));
      return header;
    }));
    const actions = node('th', 'Record', 'detail-column');
    actions.scope = 'col';
    columns.append(actions);

    const rows = document.createDocumentFragment();
    const cards = document.createDocumentFragment();
    for (const record of records) {
      const row = node('tr');
      row.addEventListener('click', () => showRecord(record));
      const item = node('li');
      const card = node('button', undefined, 'card');
      card.type = 'button';
      card.addEventListener('click', () => showRecord(record));
      for (const field of preview) {
        const cell = node('td');
        cell.append(previewValue(record, field));
        row.append(cell);
      }
      const present = preview.filter(field => Object.hasOwn(record, field));
      const cardFields = present.length ? present : Object.keys(record).filter(field => !systemFields.includes(field)).slice(0, 5);
      for (const field of cardFields) {
        const entry = node('span', undefined, 'card-field');
        entry.append(node('span', previewLabel(field), 'card-label record-preview'), previewValue(record, field));
        card.append(entry);
      }
      const action = node('td');
      const details = node('button', 'Details', 'btn');
      details.type = 'button';
      details.setAttribute('aria-label', 'Details for record ' + record.id);
      action.append(details);
      row.append(action);
      card.append(node('span', 'Details', 'card-detail'));
      item.append(card);
      rows.append(row);
      cards.append(item);
    }
    $('rows').replaceChildren(rows);
    $('cards').replaceChildren(cards);
    $('record-results').hidden = !records.length;
  }

  async function loadRecords(nextOffset, nextFilters = filters, nextSort = sort, syncQuery = false) {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const params = new URLSearchParams({ limit: pageSize, offset: nextOffset, sort: nextSort });
    for (const [field, value] of nextFilters) params.append(field, value);
    $('previous').disabled = true;
    $('next').disabled = true;
    status('Loading records…');
    try {
      const result = await request(base + '/' + encodeURIComponent(name) + '/records?' + params, controller.signal);
      if (pending !== controller) return;
      if (nextOffset > 0 && result.records.length === 0 && result.total < nextOffset + 1) {
        return loadRecords(Math.max(0, Math.ceil(result.total / pageSize) - 1) * pageSize, nextFilters, nextSort);
      }

      const previousFields = fields;
      fields = ['id', ...result.fields.filter(field => !systemFields.includes(field)), 'createdAt', 'updatedAt'];
      offset = nextOffset;
      filters = nextFilters;
      sort = nextSort;
      if (syncQuery || $('query').hidden || fields.length !== previousFields.length || fields.some((field, index) => field !== previousFields[index])) showQuery();
      renderRecords(result.records);
      const total = number.format(result.total);
      const count = total + (result.total === 1 ? ' matching record' : ' matching records');
      status(result.total > pageSize
        ? `${number.format(offset + 1)}–${number.format(offset + result.records.length)} of ${count}`
        : count);
      $('paging').hidden = result.total <= pageSize;
      $('previous').disabled = offset === 0;
      $('next').disabled = offset + pageSize >= result.total;
    } catch (error) {
      if (pending !== controller) return;
      status(error.message, true);
      $('record-results').hidden = true;
      $('paging').hidden = true;
    }
  }

  async function loadCollections() {
    status('Loading collections…');
    try {
      const collections = await request(base);
      const updated = collection => Date.parse(collection.updatedAt) || 0;
      collections.sort((left, right) => updated(right) - updated(left) || left.name.localeCompare(right.name));
      for (const collection of collections) {
        const item = node('li');
        const link = node('a', undefined, 'app-link');
        link.href = '?' + new URLSearchParams({ name: collection.name });
        const count = number.format(collection.recordCount);
        const badge = node('span', collection.name.charAt(0), 'app-icon');
        badge.setAttribute('aria-hidden', 'true');
        if (collection.iconUrl) {
          const image = node('img');
          image.alt = '';
          image.loading = 'lazy';
          image.addEventListener('error', () => { badge.textContent = collection.name.charAt(0); }, { once: true });
          image.src = collection.iconUrl;
          badge.replaceChildren(image);
        }
        const copy = node('span', undefined, 'app-copy');
        copy.append(node('strong', collection.name, 'app-title'),
                    node('small', count + (collection.recordCount === 1 ? ' record' : ' records'), 'app-description'));
        link.append(badge, copy);
        item.append(link);
        $('collection-list').append(item);
      }
      $('collection-list').hidden = !collections.length;
      status(collections.length ? '' : 'No collections yet.');
    } catch (error) {
      status(error.message, true);
    }
  }

  $('record').addEventListener('close', () => {
    $('json').textContent = '';
    $('run-response-body').textContent = '';
  });
  $('close-record').addEventListener('click', () => $('record').close());
  $('add-filter').addEventListener('click', () => addFilter().focus());
  $('query').addEventListener('submit', event => {
    event.preventDefault();
    const nextFilters = [...$('filters').children].map(row => [
      row.querySelector('.filter-field').value, row.querySelector('.filter-value').value
    ]);
    const field = $('sort').value;
    const direction = $('direction').value;
    if (!direction && field.startsWith('-')) {
      status('Fields beginning with a hyphen can only be sorted in descending order.', true);
      return;
    }
    loadRecords(0, nextFilters, direction + field);
  });
  $('reset').addEventListener('click', () => loadRecords(0, [], 'createdAt', true));
  $('previous').addEventListener('click', () => loadRecords(Math.max(0, offset - pageSize)));
  $('next').addEventListener('click', () => loadRecords(offset + pageSize));

  if (name === null) {
    loadCollections();
  } else {
    $('back').hidden = false;
    $('heading').textContent = name || 'Collections';
    if (/^[a-z0-9-]{1,48}$/.test(name)) loadRecords(0);
    else status('Collection not found.', true);
  }
})();
