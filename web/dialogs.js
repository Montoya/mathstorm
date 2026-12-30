// TMS32 has two DialogBoxParamA callers. 0x42a3c1 opens the level editor
// with its own procedure; 0x440111 handles About and the system warnings.
const INIT = 0x110, COMMAND = 0x111;
const DIALOG = 0x300, BUTTON = 0x80, STATIC = 0x82;

// Standard Win32 DLGTEMPLATE and DWORD-aligned DLGITEMTEMPLATE records.
// All ten resources use MS Sans Serif 8pt, with 6x13 base dialog units.
export function readDialog(host, id) {
  let at = host.resource(5, id);
  if (!at) return null;
  const word = () => { at += 2; return host.dv.getUint16(at - 2, true); };
  const dword = () => { at += 4; return host.dv.getUint32(at - 4, true); };
  function name() {
    let c = word(), text = '';
    if (c === 0xffff) return word();
    for (; c; c = word()) text += String.fromCharCode(c);
    return text;
  }
  const rect = () => ({
    x: Math.round(word() * 6 / 4), y: Math.round(word() * 13 / 8),
    width: Math.round(word() * 6 / 4), height: Math.round(word() * 13 / 8),
  });

  const style = dword();
  dword(); // extended style
  const count = word();
  const dialog = { ...rect(), style, items: [] };
  name(); name(); // menu and class
  dialog.title = name();
  if (style & 0x40) { word(); name(); }
  let group = 0;
  for (let i = 0; i < count; i++) {
    at = (at + 3) & ~3;
    const style = dword();
    dword();
    if (style & 0x20000) group++;
    const item = { ...rect(), style, group, id: word(), type: name(), text: name() };
    const extra = word();
    if (extra) at += extra - 2;
    dialog.items.push(item);
    if (item.type === BUTTON && (style & 15) === 1) dialog.defaultId = item.id;
  }
  return dialog;
}

function element(parent, tag, cls, text = '') {
  const el = parent.ownerDocument.createElement(tag);
  if (cls) el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}

function show(host, dialog, send) {
  const stage = host.canvas.parentElement;
  const overlay = element(stage, 'dialog', 'win-modal');
  const box = element(overlay, 'section', 'win-dialog');
  overlay.setAttribute('aria-label', dialog.title);
  overlay.oncancel = event => event.preventDefault();
  const bar = element(box, 'div', 'win-bar', dialog.title);
  const body = element(box, 'div', 'win-body');
  const shortcuts = new Map();
  const resize = () => {
    const bounds = stage.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2 - stage.ownerDocument.defaultView.innerHeight / 2;
    box.style.transform = 'translateY(' + y + 'px) scale(' + stage.clientWidth / 640 + ')';
  };
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();

  function choose(id) {
    if (host.paused) send(id);
  }

  if (dialog.cancelId) {
    const close = element(bar, 'button', 'win-close', '×');
    close.tabIndex = -1;
    close.setAttribute('aria-label', 'Close');
    close.onclick = () => choose(dialog.cancelId);
  }
  function button(parent, item) {
    const btn = element(parent, 'button', 'win-button');
    if (item.id === dialog.defaultId) btn.classList.add('win-default');
    btn.onclick = () => choose(item.id);
    const i = item.text.indexOf('&');
    if (i >= 0) {
      const key = item.text[i + 1];
      btn.append(item.text.slice(0, i));
      element(btn, 'u', '', key);
      btn.append(item.text.slice(i + 2));
      shortcuts.set(key.toLowerCase(), btn);
    } else btn.textContent = item.text;
    return btn;
  }

  if (dialog.items) {
    body.style.width = dialog.width + 'px';
    body.style.height = dialog.height + 'px';
    for (const item of dialog.items) {
      let el;
      const kind = item.style & 15;
      if (item.type === STATIC) {
        el = element(body, 'div', 'win-label', item.text);
        if (kind === 1) el.style.textAlign = 'center';
        if (item.height <= 13) el.style.whiteSpace = 'nowrap';
      } else if (kind === 9 || kind === 3) {
        el = element(body, 'label', 'win-check');
        const input = element(el, 'input');
        input.type = kind === 9 ? 'radio' : 'checkbox';
        input.name = 'group' + item.group;
        input.checked = !!item.checked;
        input.onchange = () => choose(item.id);
        element(el, 'span', '', item.text);
      } else el = button(body, item);
      Object.assign(el.style, {
        position: 'absolute', left: item.x + 'px', top: item.y + 'px',
        width: item.width + 'px', height: item.height + 'px',
      });
    }
  } else {
    const row = element(body, 'div', 'win-message');
    if (dialog.icon) element(row, 'div', 'win-icon', dialog.icon).setAttribute('aria-hidden', 'true');
    element(row, 'div', 'win-text', dialog.message);
    const buttons = element(body, 'div', 'win-buttons');
    for (const item of dialog.buttons) button(buttons, item);
  }

  const primary = box.querySelector('.win-default');
  overlay.showModal();
  primary?.focus({preventScroll: true});
  overlay.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      if (dialog.cancelId) choose(dialog.cancelId);
    } else if (event.key === 'Enter') {
      (event.target.matches('button') ? event.target : primary)?.click();
    } else if (event.key === 'Tab') {
      const controls = [...body.querySelectorAll('button, input:checked, input[type=checkbox]')];
      const i = controls.indexOf(event.target) + (event.shiftKey ? -1 : 1);
      controls[(i + controls.length) % controls.length]?.focus();
    } else if (shortcuts.has(event.key.toLowerCase()) && !event.ctrlKey && !event.metaKey) {
      shortcuts.get(event.key.toLowerCase()).click();
    } else return;
    event.preventDefault();
  };
  return () => {
    observer.disconnect();
    overlay.close();
    overlay.remove();
    host.canvas.focus({preventScroll: true});
  };
}

export function dialogImports(host) {
  let active;
  host.setDialogTitle = (hwnd, ptr) => {
    if (hwnd === DIALOG && active) active.title = host.str(ptr);
  };
  return {
    DialogBoxParamA(instance, id, parent, proc, param) {
      const dialog = readDialog(host, id);
      if (!dialog) return -1;
      active = dialog;
      if (dialog.style & 0x80000) dialog.cancelId = 2;
      const command = id => ({ address: proc, args: [DIALOG, COMMAND, id, 0], after });
      function after() {
        if (dialog.result !== undefined) {
          dialog.close?.();
          active = null;
          return dialog.result;
        }
        if (!host.canvas) {
          return command(host.onDialog?.(id, dialog) ?? dialog.defaultId);
        }
        dialog.close ??= show(host, dialog, id => host.resumeDialog(command(id)));
        return {wait: true};
      }
      return { address: proc, args: [DIALOG, INIT, 0, param], after };
    },
    EndDialog(hwnd, result) {
      if (hwnd !== DIALOG || !active) return 0;
      active.result = result;
      return 1;
    },
    CheckRadioButton(hwnd, first, last, value) {
      if (hwnd !== DIALOG || !active) return 0;
      for (const item of active.items) {
        if (item.id >= first && item.id <= last) item.checked = item.id === value;
      }
      return 1;
    },
    MessageBoxA(hwnd, message, title, flags) {
      const kind = flags & 15;
      const buttons = kind === 4
        ? [{id: 6, text: '&Yes'}, {id: 7, text: '&No'}]
        : [{id: 1, text: 'OK'}];
      if (kind === 1) buttons.push({id: 2, text: 'Cancel'});
      const dialog = {
        title: host.str(title), message: host.str(message), buttons,
        icon: ({32: '?', 48: '!', 64: 'i'})[flags & 0xf0],
        defaultId: buttons[(flags >> 8) & 3]?.id ?? buttons[0].id,
        cancelId: kind === 4 ? 0 : buttons.at(-1).id,
      };
      if (!host.canvas) return host.onDialog?.(0, dialog) ?? dialog.defaultId;
      const close = show(host, dialog, result => {
        close();
        host.resumeDialog(result);
      });
      return {wait: true};
    },
  };
}
