(() => {
  // A custom page (including its outer shell) never hosts Hub feedback.
  if (window !== window.top || location.pathname.startsWith('/pages/')) return;
  const host = document.createElement('aside');
  host.id = 'hub-feedback';
  host.setAttribute('aria-label', 'Hub feedback');
  document.body.append(host);
  const root = host.attachShadow({mode:'open'});
  if (document.body.matches('.hub-ui,.notebook-page,[data-hub-shell]')) host.setAttribute('hub-screen','');
  const launcher = document.querySelector('my-hub-workspace')?.shadowRoot?.querySelector('#feedback-launch');
  if (launcher) host.setAttribute('integrated', '');
  root.innerHTML = `<style>
    :host {position:fixed;z-index:2147483646;right:0;bottom:0;width:0;height:0;overflow:visible;font:14px/1.4 system-ui,sans-serif}
    .dock {position:fixed;z-index:2147483646;right:max(10px,env(safe-area-inset-right));bottom:max(6px,env(safe-area-inset-bottom));color:var(--qt-ink,CanvasText)}
    button,select,textarea {font:inherit;color:inherit}
    button,select,form,textarea {border:1px solid var(--qt-line,#bacbc8);border-radius:6px;background:var(--qt-surface,Canvas)}
    button {cursor:pointer;padding:6px 10px}
    #toggle {color:#fff;background:#0f766e;border:0}
    form {position:absolute;bottom:calc(100% + 8px);right:0;width:min(300px,calc(100vw - 44px));padding:12px;box-shadow:0 4px 20px #0002;max-height:65dvh;overflow:auto}
    label {display:grid;gap:4px;margin-bottom:8px} textarea {box-sizing:border-box;width:100%;padding:7px;resize:vertical}
    [role=status]:empty {display:none} [role=status] {margin:6px 0}
    @media(max-width:600px){.dock{bottom:max(8px,env(safe-area-inset-bottom));right:max(8px,env(safe-area-inset-right));left:auto;text-align:right;background:transparent;padding:0}form{text-align:left;right:0}}
    :host([hub-screen]) :is(button,select){min-height:44px;min-width:44px;border-radius:8px}
    :host([hub-screen]) :is(form,textarea){border-radius:8px}
    :host([hub-screen]) button[type=submit]{background:#0f766e;color:white;border-color:#0f766e}
    :host([hub-screen]) :focus-visible{outline:2px solid var(--qt-accent,#0f766e);outline-offset:2px}
    @media(max-width:48rem){:host([hub-screen]) :is(select,textarea){font-size:16px}}
    :host([integrated]) .dock {top:calc(var(--qt-bar,64px) + 8px);right:16px;bottom:auto}
    :host([integrated]) #toggle {display:none}
    :host([integrated]) form {top:0;bottom:auto;padding:20px;border-radius:12px;box-shadow:0 12px 40px #10243a33}
    </style><div class="dock"><button id="toggle" aria-expanded="false" aria-controls="note">Feedback</button>
    <form hidden id="note"><label>Feedback<textarea rows="3" maxlength="4000" required></textarea></label>
    <button type="submit">Send</button> <button type="button" id="cancel">Cancel</button><p role="status"></p></form></div>`;
  const form = root.querySelector('form'), toggle = root.querySelector('#toggle');
  const note = root.querySelector('textarea'), status = root.querySelector('[role=status]');
  let saving = false;
  function open(show) {
    form.hidden = !show;
    toggle.setAttribute('aria-expanded', String(show));
    toggle.textContent = 'Feedback';
    launcher?.setAttribute('aria-expanded', String(show));
    (show ? note : launcher || toggle).focus();
  }
  form.onkeydown = event => {
    if (event.key === 'Escape' && !saving) { event.stopPropagation(); open(false); }
  };
  document.addEventListener('hub-feedback-toggle', () => { if (!saving) open(form.hidden); });
  document.addEventListener('pointerdown', event => {
    if (!form.hidden && !saving && !event.composedPath().includes(host) && !event.composedPath().includes(launcher)) open(false);
  });
  toggle.onclick = () => { if (!saving) open(form.hidden); };
  root.querySelector('#cancel').onclick = () => open(false);
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving) return;
    if (!note.value.trim()) {status.textContent = 'Enter a note.'; note.focus(); return;}
    saving = true;
    for (const field of form.elements) field.disabled = true;
    status.textContent = 'Saving…';
    try {
      const response = await fetch('/api/collections/feedback/records', {method:'POST',
        headers:{'Content-Type':'application/json'}, body:JSON.stringify({text:note.value.trim(),
          page:location.pathname,pageTitle:document.title,for:'agent',status:'open'})});
      if (!response.ok) throw Error((await response.json()).error || 'Could not save feedback.');
      form.reset();
      status.textContent = '';
      open(false);
      toggle.textContent = 'Saved';
      setTimeout(() => { if (toggle.textContent === 'Saved') toggle.textContent = 'Feedback'; }, 1800);
    } catch (error) { status.textContent = error.message; }
    finally { saving = false; for (const field of form.elements) field.disabled = false; }
  };
})();
