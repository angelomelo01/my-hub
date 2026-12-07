(() => {
  const root = document.documentElement;
  const home = location.pathname === '/' || location.pathname.endsWith('/index.html');
  const notebook = location.pathname.endsWith('/notebook.html');
  const reminders = location.pathname.endsWith('/reminders.html');
  const files = location.pathname.endsWith('/files.html');
  const todos = location.pathname.endsWith('/todos.html');
  const links = location.pathname.endsWith('/links.html');
  const pages = location.pathname.endsWith('/pages.html');
  const shortcuts = location.pathname.endsWith('/shortcuts.html');
  const collections = location.pathname.endsWith('/collections.html');
  const settings = location.pathname.endsWith('/settings.html');
  const paths = {
    home: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    notebook: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8m-8 4h6"/>',
    files: '<path d="M3 7V5a1 1 0 0 1 1-1h5l3 3h8a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    review: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M4 14h16m-9-5v11"/>',
    reminders: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 4v4m8-4v4M4 10h16m-11 5h6"/>',
    links: '<path d="M10 13a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1.5 1.5m2.5 5a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1.5-1.5"/>',
    pages: '<path d="M6 3h8l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M14 3v5h5M8 13h8m-8 4h8"/>',
    todos: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="m8 12 3 3 5-6"/>',
    theme: '<path d="M20.9 13.4A9 9 0 0 1 10.6 3.1 9 9 0 1 0 20.9 13.4Z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4"/><circle cx="12" cy="12" r="8"/>',
    logout: '<path d="M10 17l5-5-5-5m5 5H3m9-8h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-7"/>',
    feedback: '<path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-3 3V11.5a8.5 8.5 0 0 1 17-0Z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4 20-7Zm0 0L11 13"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    menu: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>'
  };
  const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
  const host = document.createElement('my-hub-workspace');
  const shell = host.attachShadow({ mode: 'open' });
  shell.innerHTML = `
    <style>
      :host { font: 500 15px/1.5 system-ui, sans-serif; color: var(--qt-ink); }
      * { box-sizing: border-box; }
      a { color: inherit; text-decoration: none; }
      svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; flex: none; }
      button { font: inherit; color: inherit; cursor: pointer; }
      :focus-visible { outline: 2px solid var(--qt-accent); outline-offset: 1px; }
      nav { position: fixed; inset: var(--qt-bar) auto 0 0; width: var(--qt-inset); display: flex; flex-direction: column; gap: 4px; overflow: auto; scrollbar-width: thin; padding: 20px 12px; background: var(--qt-rail); border-right: 1px solid var(--qt-line); }
      .item { position: relative; display: flex; align-items: center; width: 100%; min-height: var(--qt-control); gap: 12px; padding: 0 12px; background: transparent; border: 0; border-radius: var(--qt-radius); white-space: nowrap; }
      .item:hover, header button:hover { background: var(--qt-hover); }
      .item[aria-current] { background: var(--qt-selected); color: var(--qt-accent); font-weight: 650; }
      details[open] > summary .disclosure { transform: rotate(180deg); }
      .item:focus-visible { outline-offset: -2px; }
      .session { margin-top: auto; padding-top: 8px; }
      .session summary { cursor: pointer; list-style: none; }
      .session summary::-webkit-details-marker { display: none; }
      .session[open] summary { color: var(--qt-accent-hover); }
      :host([hub-screen]) {--qt-control:44px}
      :host([hub-screen]) :focus-visible {outline-width:2px}
      .skip-content {position:fixed;top:2px;left:8px;transform:translateY(-150%);z-index:8;padding:8px 12px;border:2px solid var(--qt-accent);border-radius:8px;background:var(--qt-surface)}
      .skip-content:focus {transform:none}
      .scrim { display: none; }
      header { position: fixed; inset: 0 0 auto; height: var(--qt-bar); display: flex; align-items: center; gap: 12px; padding: 0 16px; background: var(--qt-surface); border-bottom: 1px solid var(--qt-line); }
      header .theme { margin-inline-start: auto; }
      header strong { font-size: 18px; letter-spacing: -.025em; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 650; }
      header button { display: grid; place-items: center; width: var(--qt-control); height: var(--qt-control); flex: none; padding: 0; border: 1px solid var(--qt-control-line); border-radius: var(--qt-radius); background: var(--qt-surface); transition: background .1s, border-color .1s, color .1s; }
      #agent-launch[hidden] { display: none; }
      #tool-launch { margin-inline-start: auto; width: min(300px, 28vw); display: flex; gap: 10px; justify-content: flex-start; padding: 0 12px; color: var(--qt-muted); background: var(--qt-rail); }
      .search-label { font-size: 14px; font-weight: 400; }
      @media(max-width:48rem) { #tool-launch { width:44px; justify-content:center; padding:0; } .search-label { display:none; } }
      header .theme { margin-inline-start: 0; }
      #tool-palette {
        width: min(34rem, calc(100% - 24px)); max-height: 75dvh; margin: min(12dvh, 96px) auto auto;
        padding: 0; overflow: hidden; border: 1px solid var(--qt-control-line); border-radius: 10px;
        background: var(--qt-surface); color: var(--qt-ink); box-shadow: 0 16px 48px #0f172a33;
      }
      #tool-palette::backdrop { background: #0f172a65; }
      .palette-bar { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--qt-line); }
      #tool-query { width: 100%; min-width: 0; padding: 6px 0; border: 0; background: transparent; color: inherit; font: 16px/1.4 system-ui, sans-serif; }
      #tool-options { max-height: min(50dvh, 22rem); overflow: auto; padding: 6px; margin: 0; list-style: none; }
      #tool-options:empty, #tool-feedback:empty { display: none; }
      #tool-options li { display: flex; align-items: center; min-height: 44px; padding: 6px 10px; border-radius: var(--qt-radius); cursor: pointer; }
      #tool-options li { justify-content: space-between; gap: 12px; overflow-wrap: anywhere; }
      .tool-match-label { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .hub-page-icon { width: 24px; height: 24px; flex: 0 0 24px; object-fit: cover; border-radius: 5px; }
      .tool-area { flex: none; color: var(--qt-muted); font-size: 12px; }
      #tool-options li:hover, #tool-options [aria-selected="true"] { background: var(--qt-selected); color: var(--qt-accent-hover); }
      #tool-feedback { padding: 12px 14px; margin: 0; color: var(--qt-muted); }
      .palette-close { min-height: 32px; border: 1px solid var(--qt-control-line); border-radius: var(--qt-radius); background: var(--qt-surface); }
      @media (min-width: 48.001rem) {
        :host(:not([expanded])) .item { justify-content: center; padding: 0; }
        :host(:not([expanded])) .item span { display: none; }
      }
      @media (max-width: 48rem) {
        header button { width: 44px; height: 44px; }
        header {gap:6px;padding-inline:8px}
        header strong {font-size:16px}
        .palette-close { min-height: 44px; }
        nav {
          width: min(18rem, calc(100% - 3rem)); z-index: 1;
          padding-bottom: max(8px, env(safe-area-inset-bottom));
          overscroll-behavior: contain; touch-action: pan-y;
          transform: translateX(-100%); visibility: hidden;
          transition: transform 200ms ease, visibility 0s linear 200ms;
        }
        header { z-index: 2; }
        .scrim {
          display: block; position: fixed; inset: var(--qt-bar) 0 0;
          background: #0f172a70; opacity: 0; visibility: hidden; pointer-events: none;
          transition: opacity 200ms ease, visibility 0s linear 200ms;
        }
        :host([mobile-open]) nav, :host([mobile-open]) .scrim {
          visibility: visible; transition-delay: 0s;
        }
        :host([mobile-open]) nav { transform: translateX(0); }
        :host([mobile-open]) .scrim { opacity: 1; pointer-events: auto; }
        .item { min-height: 44px; font-size: 1rem; }
      }
      @media (prefers-reduced-motion: reduce) {
        nav, .scrim { transition: none; }
      }
      @media print { :host { display: none; } }
    </style>
    <div class="scrim" aria-hidden="true"></div>
    <nav id="navigation" aria-label="My Hub">
      <a class="item" href="index.html" aria-label="Home" title="Home"${home ? ' aria-current="page"' : ''}>${icon('home')}<span>Home</span></a>
      <a class="item" href="notebook.html" aria-label="Notebook" title="Notebook"${notebook ? ' aria-current="page"' : ''}>${icon('notebook')}<span>Notebook</span></a>
      <a class="item" href="reminders.html" aria-label="Reminders" title="Reminders"${reminders ? ' aria-current="page"' : ''}>${icon('reminders')}<span>Reminders</span></a>
      <a class="item" href="todos.html" aria-label="To Do" title="To Do"${todos ? ' aria-current="page"' : ''}>${icon('todos')}<span>To Do</span></a>
      <a class="item" href="files.html" aria-label="Files" title="Files"${files ? ' aria-current="page"' : ''}>${icon('files')}<span>Files</span></a>
      <a class="item" href="links.html" aria-label="Links" title="Links"${links ? ' aria-current="page"' : ''}>${icon('links')}<span>Links</span></a>
      <a class="item" href="pages.html" aria-label="Pages" title="Pages"${pages ? ' aria-current="page"' : ''}>${icon('pages')}<span>Pages</span></a>
      <a class="item" href="shortcuts.html" aria-label="Shortcuts" title="Shortcuts"${shortcuts ? ' aria-current="page"' : ''}>${icon('links')}<span>Shortcuts</span></a>
      <a class="item" href="collections.html" aria-label="Collections" title="Collections"${collections ? ' aria-current="page"' : ''}>${icon('review')}<span>Collections</span></a>
      <details class="session">
        <summary class="item" aria-label="Account" title="Account">${icon('settings')}<span>Account</span></summary>
        <a class="item" href="/settings.html" aria-label="Settings" title="Settings"${settings ? ' aria-current="page"' : ''}>${icon('settings')}<span>Settings</span></a>
        <form method="post" action="/sign-out">
          <button class="item" type="submit" aria-label="Sign out" title="Sign out">${icon('logout')}<span>Sign out</span></button>
        </form>
      </details>
    </nav>
    <header>
      <button type="button" id="toggle" aria-label="Toggle sidebar" aria-controls="navigation">${icon('menu')}</button>
      <strong></strong>
      <button type="button" id="tool-launch" aria-label="Find a tool" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" title="Find a tool (Ctrl+K or ⌘K)">${icon('search')}<span class="search-label">Search the Hub…</span></button>
      <button type="button" id="agent-launch" aria-label="Ask an agent" aria-haspopup="dialog" title="Ask an agent" hidden>${icon('send')}</button>
      <button type="button" id="feedback-launch" aria-label="Feedback" aria-expanded="false" title="Feedback">${icon('feedback')}</button>
      <button type="button" id="theme" class="theme" aria-label="Dark mode" title="Dark mode">${icon('theme')}</button>
    </header>
    <dialog id="tool-palette" aria-label="Find a tool">
      <div class="palette-bar">
        ${icon('search')}
        <input id="tool-query" type="text" role="combobox" aria-label="Search the Hub" aria-controls="tool-options" aria-autocomplete="list" aria-expanded="false" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Search the Hub…" autofocus>
        <button type="button" class="palette-close" aria-label="Close tool search">Close</button>
      </div>
      <ul id="tool-options" role="listbox" aria-label="Matching tools and items"></ul>
      <p id="tool-feedback" role="status"></p>
    </dialog>`;

  const layout = document.createElement('style');
  layout.textContent = `
    :root {
      color-scheme: light;
      --qt-accent: #0f766e;
      --qt-accent-solid: #0f766e;
      --qt-accent-solid-hover: #115e59;
      --qt-accent-hover: #115e59;
      --qt-selected: #e6f4f1;
      --qt-focus-ring: #a7d4cb;
      --qt-surface: #fff;
      --qt-rail: #f6f8fa;
      --qt-hover: #edf2f4;
      --qt-line: #dce3e8;
      --qt-control-line: #bcc9d0;
      --qt-ink: #203047;
      --qt-muted: #526172;
      --qt-control: 44px;
      --qt-radius: 8px;
      --qt-button-hover: #f3f4f6;
      --qt-button-ink: #374151;
    }
    @media screen { :root[data-qt-theme="dark"] {
      color-scheme: dark;
      --qt-accent: #69d7c8;
      --qt-accent-hover: #a1e8de;
      --qt-accent-solid: #0f766e;
      --qt-accent-solid-hover: #137f75;
      --qt-selected: #173b38;
      --qt-focus-ring: #2d605a;
      --qt-surface: #171c22;
      --qt-rail: #1d242b;
      --qt-button-hover: #23272f;
      --qt-button-ink: #c4ccd7;
      --qt-hover: #252e37;
      --qt-line: #303b46;
      --qt-control-line: #465562;
      --qt-ink: #e3eaf1;
      --qt-muted: #a0aebb;
    } }
    :where(button, input, textarea, select, a, summary):focus-visible { outline: 2px solid var(--qt-accent); outline-offset: 2px; }
    html.qt-workspace {
      --qt-bar: 64px;
      --qt-inset: 64px;
      --qt-height: calc(100dvh - var(--qt-bar));
      box-sizing: border-box;
      padding: var(--qt-bar) 0 0 var(--qt-inset);
      scroll-padding-top: var(--qt-bar);
    }
    html.qt-workspace.qt-expanded { --qt-inset: 208px; }
    my-hub-workspace { position: fixed; inset: 0 auto auto 0; width: 0; height: 0; display: block; z-index: 110; }
    @media (max-width: 48rem) { html.qt-workspace, html.qt-workspace.qt-expanded { --qt-inset: 0px; --qt-bar: 56px; }
      html.qt-drawer-open { overflow: hidden; }
      .qt-workspace :is(input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"]), select, textarea) {
        min-width: 0; max-width: 100%; font-size: max(16px, 1rem);
      }
      .qt-workspace :is(button, input:not([type="checkbox"], [type="radio"], [type="range"], [type="color"]), select, label.btn) {
        min-height: 44px;
      }
      .qt-workspace [data-qt-utility] :is(.btn, .btn-upload, .file-label, .tab-btn) { min-height: 44px; }
      .qt-workspace main, .qt-workspace fieldset { min-inline-size: 0; }
      .qt-workspace :is(img, video, canvas, pre, textarea) { max-inline-size: 100%; }
      .qt-workspace pre { overflow-x: auto; }
      .qt-workspace dialog { max-inline-size: calc(100% - 24px); }
      .qt-workspace [data-qt-utility] :is(.button-row, .toolbar, .actions) { flex-wrap: wrap; }
      .qt-workspace :is(.file-actions, .actions) > :is(button, summary) { min-width: 44px; }
    }
    @media screen {
      .qt-workspace :is(button.btn, label.btn, button:not([class]), button.icon-button, .btn-upload, .file-label):not(:where(
        .tree *, .menu-items *, .mode *, .toggle-group *, .tab-btn, .folder-link, .file-link, #notes-toggle
      )) {
        border: 1px solid var(--qt-control-line);
        border-radius: var(--qt-radius);
        font-weight: 500;
        transition: background .1s, border-color .1s, color .1s;
      }
      .qt-workspace :is(button.btn, label.btn, button:not([class]), button.icon-button, .btn-upload, .file-label):not(:where(
        .tree *, .menu-items *, .mode *, .toggle-group *, .tab-btn, .folder-link, .file-link, #notes-toggle,
        .primary, .ghost, .on, .active, .danger, [aria-pressed], [type="submit"], #upload
      )) {
        background: var(--qt-surface);
        color: var(--qt-button-ink);
      }
      .qt-workspace :is(button.btn, label.btn, button:not([class]), button.icon-button, .btn-upload, .file-label):not(:where(
        .tree *, .menu-items *, .mode *, .toggle-group *, .tab-btn, .folder-link, .file-link, #notes-toggle,
        .primary, .ghost, .on, .active, .danger, [aria-pressed], [type="submit"], #upload
      )):hover:not(:disabled) {
        background: var(--qt-button-hover);
      }
      .qt-workspace :is(button.btn, label.btn).ghost { border-color: transparent; }
      .qt-workspace :is(button.btn, button.primary, label.btn).primary { border-color: var(--qt-accent); }
      .qt-workspace :is(button.btn, label.btn).on { border-color: var(--qt-focus-ring); }
    }
    @media screen {
      .qt-workspace [data-qt-utility] [data-qt-toolbar] {
        min-height: 40px; height: auto; gap: 8px; padding: 4px 12px;
        border-bottom: 1px solid var(--qt-line); box-shadow: none; background: var(--qt-surface);
      }
      .qt-workspace [data-qt-utility] [data-qt-toolbar="title-only"],
      .qt-workspace [data-qt-toolbar] :is(.back-link, .header-divider, .page-title, [data-qt-local-title]),
      .qt-workspace [data-qt-toolbar] > .header-left:not(:has(:is(button, input, select))),
      .qt-workspace [data-qt-toolbar].topbar > h1,
      .qt-workspace [data-qt-compact-layout] > h1 { display: none; }
      .qt-workspace [data-qt-utility] [data-qt-toolbar] :is(.header-right, .header-actions, .controls, .title-group) {
        min-width: 0; flex-wrap: wrap; gap: 4px 8px;
      }
      .qt-workspace [data-qt-utility] :is(button.btn, label.btn, .btn-upload, .file-label, .tab-btn) {
        min-height: var(--qt-control); border-radius: var(--qt-radius);
      }
      .qt-workspace [data-qt-compact-layout] { padding: 12px 16px 24px; }
      .qt-workspace [data-qt-compact-layout] > .subtitle { margin: 0 0 12px; }
      .qt-workspace [data-qt-compact-layout] > .panel {
        border: 0; border-top: 1px solid var(--qt-line); border-radius: 0;
        box-shadow: none; padding: 12px 0; margin-bottom: 4px;
      }
      @media (max-width: 48rem) {
        .qt-workspace [data-qt-utility] [data-qt-toolbar] { flex-wrap: wrap; padding-inline: 8px; }
      }
    }
    @media screen and (max-width: 48rem) {
      .qt-workspace [data-qt-utility] :is(button.btn, label.btn, .btn-upload, .file-label, .tab-btn) { min-height: 44px; }
    }
    @media screen {
      [data-hub-list] main > h1, [data-hub-list] main > header h1 {
        font-size: 1.4rem; line-height: 1.2; font-weight: 700; letter-spacing: -.025em;
      }
      [data-hub-list] main > :where(header, h1) { margin-block-end: 12px; }
      [data-hub-list] main :is(input:not([type="checkbox"], [type="radio"]), select, textarea) {
        border-color: var(--qt-control-line); border-radius: var(--qt-radius);
      }
      [data-hub-list] main :is(input, select, textarea):focus-visible { outline-offset: 1px; }
      [data-hub-list] main > [role="status"]:empty { display: none; }
    }
    .qt-workspace :is(.page-title, .link-title):has(> .hub-page-icon) {
      display: inline-flex; align-items: center; gap: 8px; max-width: 100%;
    }
    .hub-page-icon {
      width: 24px; height: 24px; flex: 0 0 24px; object-fit: cover; border-radius: 5px;
    }
    .qt-workspace li:is([id^="task-"], [id^="reminder-"], [id^="file-"], [id^="link-"]):target {
      outline: 2px solid var(--qt-accent);
      outline-offset: -1px;
      border-radius: var(--qt-radius);
    }
    @media print { html.qt-workspace { padding: 0; --qt-height: auto; } }
  `;
  document.head.append(layout);
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  let preference;
  try { preference = localStorage.getItem('qt-theme'); } catch { /* Storage may be unavailable. */ }
  if (root.classList.contains('qt-embedded')) {
    const applyEmbeddedTheme = () => { root.dataset.qtTheme = preference || (systemTheme.matches ? 'dark' : 'light'); };
    applyEmbeddedTheme();
    systemTheme.addEventListener('change', applyEmbeddedTheme);
    return;
  }
  const hubName = root.dataset.hubName || 'My Hub';
  shell.querySelector('strong').textContent = hubName;
  shell.querySelector('nav').setAttribute('aria-label', hubName);
  document.body.prepend(host);
  if (document.body.matches('.hub-ui,.notebook-page')) {
    host.setAttribute('hub-screen', '');
    const main = document.querySelector('main');
    main.id ||= 'hub-content';
    main.tabIndex = -1;
    const skip = document.createElement('a');
    skip.className = 'skip-content';
    skip.href = '#' + main.id;
    skip.textContent = 'Skip to content';
    shell.prepend(skip);
    skip.onclick = event => {
      event.preventDefault();
      main.focus();
    };
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      const actions = event.target.closest?.('.app-actions[open]');
      if (actions) {
        actions.open = false;
        actions.querySelector('summary').focus();
      }
    });
    document.addEventListener('pointerdown', event => {
      for (const actions of document.querySelectorAll('.app-actions[open]')) {
        if (!actions.contains(event.target)) actions.open = false;
      }
    });
  }
  let expanded = true;
  try { expanded = localStorage.getItem('qt-sidebar-expanded') !== 'false'; } catch {}
  host.toggleAttribute('expanded', expanded);
  root.classList.add('qt-workspace');
  root.classList.toggle('qt-expanded', expanded);
  shell.querySelector('#feedback-launch').addEventListener('click', () => document.dispatchEvent(new Event('hub-feedback-toggle')));
  const theme = shell.querySelector('#theme');
  function applyTheme() {
    const dark = preference ? preference === 'dark' : systemTheme.matches;
    root.dataset.qtTheme = dark ? 'dark' : 'light';
    theme.setAttribute('aria-pressed', String(dark));
    theme.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    theme.setAttribute('aria-label', theme.title);
  }
  theme.addEventListener('click', () => {
    preference = root.dataset.qtTheme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('qt-theme', preference); } catch { /* Keep the current choice for this page. */ }
    applyTheme();
  });
  systemTheme.addEventListener('change', applyTheme);
  applyTheme();
  const mobile = matchMedia('(max-width: 48rem)');
  const toggle = shell.querySelector('#toggle');
  toggle.title = 'Toggle sidebar (Ctrl+B)';
  toggle.setAttribute('aria-keyshortcuts', 'Control+B');

  const nav = shell.querySelector('nav');
  const account = shell.querySelector('.session');
  const blockedContent = new Set();

  function syncSidebar() {
    const opened = mobile.matches && host.hasAttribute('mobile-open');
    toggle.setAttribute('aria-expanded', String(mobile.matches ? opened : host.hasAttribute('expanded')));
    nav.inert = mobile.matches && !opened;
    root.classList.toggle('qt-drawer-open', opened);
    if (opened) {
      for (const element of document.body.children) {
        if (element !== host && !element.inert) {
          element.inert = true;
          blockedContent.add(element);
        }
      }
    } else {
      for (const element of blockedContent) element.inert = false;
      blockedContent.clear();
    }
  }

  function closeMobile() {
    if (nav.contains(shell.activeElement)) toggle.focus();
    host.removeAttribute('mobile-open');
    account.open = false;
    syncSidebar();
  }

  toggle.addEventListener('click', () => {
    if (mobile.matches) {
      if (host.hasAttribute('mobile-open')) closeMobile();
      else {
        host.setAttribute('mobile-open', '');
        syncSidebar();
        nav.querySelector('a').focus({ preventScroll: true });
      }
    } else {
      const expanded = host.toggleAttribute('expanded');
      root.classList.toggle('qt-expanded', expanded);
      try { localStorage.setItem('qt-sidebar-expanded', String(expanded)); } catch {}
      syncSidebar();
    }
  });
  mobile.addEventListener('change', closeMobile);
  window.addEventListener('pagehide', () => { if (mobile.matches) closeMobile(); });
  shell.querySelector('.scrim').addEventListener('click', closeMobile);
  document.addEventListener('pointerdown', event => {
    if (!event.composedPath().includes(account)) account.open = false;
  });
  account.addEventListener('toggle', () => {
    if (account.open) account.lastElementChild.scrollIntoView({
      block: 'nearest',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    });
  });
  let touchStart;
  nav.addEventListener('touchstart', event => {
    touchStart = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  nav.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });
  nav.addEventListener('touchend', event => {
    if (touchStart && mobile.matches) {
      const touch = event.changedTouches[0];
      if (touchStart.clientX - touch.clientX > 50 && Math.abs(touchStart.clientY - touch.clientY) < 35) {
        closeMobile();
      }
    }
    touchStart = null;
  }, { passive: true });
  const palette = shell.querySelector('#tool-palette');
  const query = shell.querySelector('#tool-query');
  const options = shell.querySelector('#tool-options');
  const feedback = shell.querySelector('#tool-feedback');
  let toolDirectory;
  let matchedTools = [];
  let activeTool = -1;

  function loadToolDirectory() {
    const read = page => [
      { name: 'Home', url: '/' },
      ...[...page.querySelectorAll('#directory .tool')].flatMap(link => {
        const path = link.getAttribute('href');
        const name = link.querySelector('.tool-name')?.textContent.trim();
        return name && /^[a-z0-9_-]+\.html$/i.test(path) ? [{ name, url: '/' + path }] : [];
      }),
      { name: 'Settings', url: '/settings.html' },
      { name: 'API documentation', url: '/api-docs.html' }
    ];
    if (home) return Promise.resolve(read(document));
    if (!toolDirectory) {
      toolDirectory = fetch('/').then(async response => {
        if (!response.ok || response.redirected) throw new Error();
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        if (!page.querySelector('#directory')) throw new Error();
        return read(page);
      }).catch(error => {
        toolDirectory = null;
        throw error;
      });
    }
    return toolDirectory;
  }

  function chooseTool(index, scroll = false) {
    options.children[activeTool]?.setAttribute('aria-selected', 'false');
    activeTool = index;
    const option = options.children[index];
    if (option) {
      option.setAttribute('aria-selected', 'true');
      query.setAttribute('aria-activedescendant', option.id);
      if (scroll) option.scrollIntoView({ block: 'nearest' });
    } else {
      query.removeAttribute('aria-activedescendant');
    }
  }

  let tools = null;
  let content = [];
  let contentTimer;
  let contentRequest;
  let searchingContent = false;
  let contentFailed = false;
  let movedSelection = false;

  function renderMatches() {
    const input = query.value.trim().toLowerCase();
    const terms = input.split(/\s+/).filter(Boolean);
    const previous = movedSelection ? matchedTools[activeTool]?.url : null;
    matchedTools = [...(tools || []), ...content].map(tool => {
      const name = tool.name.toLowerCase();
      const titleMatch = terms.every(term => name.includes(term) || tool.url.toLowerCase().includes(term));
      return { tool, score: name === input ? 0 : name.startsWith(input) ? 1 : titleMatch ? 2 : 3,
        matches: tool.area || titleMatch };
    }).filter(entry => entry.matches).sort((a, b) => a.score - b.score).map(entry => entry.tool);
    options.replaceChildren(...matchedTools.map((tool, index) => {
      const item = document.createElement('li');
      item.id = 'tool-match-' + index;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      const label = document.createElement('span');
      label.className = 'tool-match-label';
      if (tool.iconUrl) {
        const image = document.createElement('img');
        image.className = 'hub-page-icon';
        image.alt = '';
        image.src = tool.iconUrl;
        image.addEventListener('error', () => image.remove(), { once: true });
        label.append(image);
      }
      label.append(document.createTextNode(tool.name));
      item.append(label);
      if (tool.area) {
        const area = document.createElement('span');
        area.className = 'tool-area';
        area.textContent = tool.area;
        item.append(area);
      }
      item.addEventListener('mousedown', event => event.preventDefault());
      item.addEventListener('click', () => openTool(index));
      return item;
    }));
    options.scrollTop = 0;
    query.setAttribute('aria-expanded', String(matchedTools.length > 0));
    const previousIndex = previous ? matchedTools.findIndex(tool => tool.url === previous) : -1;
    chooseTool(matchedTools.length ? Math.max(0, previousIndex) : -1, previousIndex > 0);
    feedback.textContent = searchingContent ? 'Searching Hub items…' : contentFailed ? 'Could not search Hub items.'
      : matchedTools.length ? '' : tools ? 'No matching tools or items.' : 'Loading tools…';
  }

  function resetContentSearch() {
    clearTimeout(contentTimer);
    contentRequest?.abort();
    contentRequest = null;
    content = [];
    searchingContent = false;
    contentFailed = false;
    movedSelection = false;
  }

  function searchContent() {
    resetContentSearch();
    const value = query.value.trim();
    if (value) {
      searchingContent = true;
      const controller = new AbortController();
      contentRequest = controller;
      contentTimer = setTimeout(async () => {
        try {
          const response = await fetch('/internal/search?' + new URLSearchParams({ q: value }), {
            signal: controller.signal
          });
          if (!response.ok || response.redirected) throw new Error();
          const result = await response.json();
          if (contentRequest === controller) content = result.results;
        } catch {
          if (contentRequest === controller) contentFailed = true;
        } finally {
          if (contentRequest === controller) {
            searchingContent = false;
            renderMatches();
          }
        }
      }, 150);
    }
    renderMatches();
  }

  function openTool(index) {
    if (!matchedTools[index]) return;
    palette.close();
    location.assign(matchedTools[index].url);
  }

  async function openPalette() {
    if (palette.open || document.querySelector('dialog[open]')) return;
    if (mobile.matches && host.hasAttribute('mobile-open')) closeMobile();
    resetContentSearch();
    query.value = '';
    query.removeAttribute('aria-activedescendant');
    query.setAttribute('aria-expanded', 'false');
    options.replaceChildren();
    matchedTools = [];
    activeTool = -1;
    feedback.textContent = 'Loading tools…';
    palette.showModal();
    query.focus();
    try {
      tools = await loadToolDirectory();
      if (palette.open) renderMatches();
    } catch {
      if (palette.open && !query.value.trim()) feedback.textContent = 'Could not load the tool directory.';
    }
  }

  shell.querySelector('#tool-launch').addEventListener('click', openPalette);
  shell.querySelector('.palette-close').addEventListener('click', () => palette.close());
  query.maxLength = 160;
  palette.addEventListener('close', () => { if (!palette.open) resetContentSearch(); });
  query.addEventListener('input', searchContent);
  query.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || !matchedTools.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      movedSelection = true;
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      chooseTool((activeTool + direction + matchedTools.length) % matchedTools.length, true);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openTool(activeTool);
    }
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
    const searchShortcut = event.ctrlKey !== event.metaKey && !event.altKey && !event.shiftKey &&
      event.key.toLowerCase() === 'k';
    if (searchShortcut) {
      event.preventDefault();
      if (!event.repeat) {
        if (palette.open) palette.close();
        else openPalette();
      }
      return;
    }
    if (palette.open) return;
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') {
      event.preventDefault();
      if (!event.repeat) {
        const focusInSidebar = shell.querySelector('nav').contains(shell.activeElement);
        toggle.click();
        if (mobile.matches && focusInSidebar && toggle.getAttribute('aria-expanded') === 'false') toggle.focus();
      }
      return;
    }
    if (event.key === 'Escape' && account.open) {
      account.open = false;
      account.querySelector('summary').focus();
      return;
    }
    if (event.key === 'Escape' && mobile.matches && host.hasAttribute('mobile-open')) {
      closeMobile();
      toggle.focus();
    }
  });

  if (!home && !settings && location.pathname !== '/api-docs.html' && /^\/[a-z0-9_-]+\.html$/i.test(location.pathname)) {
    try {
      const stored = JSON.parse(localStorage.getItem('qt-recent-tools') || '[]');
      const previous = Array.isArray(stored) ? stored : [];
      const tool = location.pathname.slice(1);
      localStorage.setItem('qt-recent-tools', JSON.stringify(
        [tool, ...previous.filter(entry => typeof entry === 'string' && entry !== tool)].slice(0, 6)
      ));
    } catch { /* Tools still work when browser storage is unavailable. */ }
  }

  syncSidebar();

  if ('serviceWorker' in navigator) {
    window.myHubServiceWorker = navigator.serviceWorker.register('/sw.js').catch(() => null);
  }
})();
