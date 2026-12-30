// RT_MENU uses a 4-byte header and nested, word-aligned sequences of
// UTF-16 menu items. TMS requests menu 102 (0x42f62a) and accelerator 103.
const POPUP = 0x10, END = 0x80, CHECKED = 8, DISABLED = 3, BY_POSITION = 0x400;

function decodeMenu(dv, p) {
  p += 4 + dv.getUint16(p + 2, true);
  function word() {
    const value = dv.getUint16(p, true);
    p += 2;
    return value;
  }
  function group() {
    const items = [];
    for (;;) {
      const flags = word();
      const id = flags & POPUP ? 0 : word();
      let label = '';
      for (let c = word(); c; c = word()) label += String.fromCharCode(c);
      items.push({ id, label, flags, checkable: !!(flags & CHECKED), children: flags & POPUP ? group() : [] });
      if (flags & END) return items;
    }
  }
  return group();
}

const styles = `
.tms-menubar {
  position:absolute; bottom:100%; left:0; width:640px; height:20px; z-index:2;
  transform-origin:bottom left;
  display:flex; align-items:stretch; background:#c0c0c0; color:#000;
  font:11px/18px "MS Sans Serif",Tahoma,Arial,sans-serif;
  white-space:nowrap; user-select:none; cursor:default;
}
.tms-menubar button {
  display:block; margin:0; padding:0 7px; background:transparent;
  border:none; border-radius:0; font:inherit; color:inherit;
  text-align:left; cursor:default;
}
.tms-menubar button:focus-visible { outline:1px dotted; outline-offset:-2px }
.tms-menubar button:hover:not(:disabled), .tms-menubar button[aria-expanded="true"],
.tms-menubar [role="menu"] button:focus { background:#000080; color:white }
.tms-menubar button:disabled { color:#808080; text-shadow:1px 1px white }
.tms-menubar [role="menu"] {
  position:absolute; top:100%; padding:2px; background:#c0c0c0;
  border:1px solid; border-color:white black black white;
  box-shadow:inset -1px -1px #808080, 2px 2px #0005;
  min-width:140px; width:max-content;
}
.tms-menubar [role="menu"] button {
  width:100%; display:flex; align-items:center; gap:20px;
  position:relative; padding:0 16px 0 20px; line-height:18px;
}
.tms-menubar [role="menu"] button[aria-checked="true"]::before {
  content:'✓'; position:absolute; left:4px; font:bold 13px Arial,sans-serif;
}
.tms-menubar [role="menu"] button span + span { margin-left:auto; }
.tms-menubar hr { border:0; border-top:1px solid #808080; border-bottom:1px solid white; margin:3px 1px; }
`;

function attachBar(host, menu) {
  const stage = host.canvas.parentElement;
  const doc = stage.ownerDocument;
  const bar = doc.createElement('div');
  bar.className = 'tms-menubar';
  bar.setAttribute('role', 'menubar');
  const style = doc.createElement('style');
  style.textContent = styles;
  bar.append(style);
  stage.append(bar);
  stage.classList.add('has-menu');
  const resize = () => {
    bar.style.transform = 'scale(' + stage.getBoundingClientRect().width / 640 + ')';
  };
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();
  const controller = new AbortController();
  const capture = { signal: controller.signal, capture: true };
  let open = null;

  // Fullscreen the page so the toolbar, dialogs and 4:3 stage stay together.
  const page = doc.documentElement;
  const enter = page?.requestFullscreen ?? page?.webkitRequestFullscreen;
  const leave = doc.exitFullscreen ?? doc.webkitExitFullscreen;
  const fullscreen = () => !!page && (doc.fullscreenElement ?? doc.webkitFullscreenElement) === page;
  async function toggleFullscreen() {
    try {
      if (fullscreen()) await leave.call(doc);
      else await enter.call(page);
    } catch (error) {
      // The browser can deny a request even when the API is available.
      console.warn('Could not change fullscreen mode.', error);
    }
  }
  const view = {
    label: '&View',
    get children() {
      const active = fullscreen();
      const allowed = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled;
      return [{
        label: active ? '&Exit Fullscreen\tEsc' : '&Enter Fullscreen',
        flags: leave && (active || (enter && allowed !== false)) ? 0 : DISABLED,
        action: toggleFullscreen,
      }];
    },
  };

  function button(item, parent) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    for (const text of item.label.split('\t')) {
      const span = doc.createElement('span');
      const i = text.indexOf('&');
      if (i >= 0) {
        const u = doc.createElement('u');
        u.textContent = text[i + 1];
        span.append(text.slice(0, i), u, text.slice(i + 2));
        b.dataset.mnemonic = text[i + 1].toLowerCase();
      } else span.textContent = text;
      b.append(span);
    }
    b.disabled = !!(item.flags & DISABLED);
    if (item.checkable) {
      b.setAttribute('role', 'menuitemcheckbox');
      b.setAttribute('aria-checked', String(!!(item.flags & CHECKED)));
    }
    parent.append(b);
    return b;
  }

  function close() {
    if (!open) return;
    open.root.setAttribute('aria-expanded', 'false');
    open.popup.remove();
    open = null;
    host.menuOpen = false;
  }

  function expand(root, items) {
    close();
    const popup = doc.createElement('div');
    popup.setAttribute('role', 'menu');
    root.setAttribute('aria-expanded', 'true');
    open = { root, popup };
    host.menuOpen = true;
    for (const item of items) {
      if (!item.id && !item.action) {
        popup.append(doc.createElement('hr'));
        continue;
      }
      const b = button(item, popup);
      b.tabIndex = -1;
      b.onclick = () => {
        close();
        host.canvas.focus({ preventScroll: true });
        // Browser actions must run in the original user gesture.
        if (item.action) item.action();
        else host.post(0x111, item.id, 0);
      };
    }
    bar.append(popup);
    popup.style.left = Math.max(0, Math.min(root.offsetLeft, bar.clientWidth - popup.offsetWidth)) + 'px';
  }

  // Insert View before Help only in the DOM. The game addresses its
  // original menu headings by position, including during scene changes.
  const roots = [...menu.slice(0, -1), view, menu.at(-1)].map(item => {
    const b = button(item, bar);
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', 'false');
    b.onclick = () => open?.root === b ? close() : expand(b, item.children);
    b.onpointerenter = () => {
      if (open && open.root !== b && !b.disabled) expand(b, item.children);
    };
    return b;
  });

  doc.addEventListener('pointerdown', e => {
    if (!open || bar.contains(e.target)) return;
    close();
    e.stopPropagation();
    e.preventDefault();
  }, capture);
  // Capturing element blur would remove the popup between pointerdown
  // and click as focus moves from a heading to one of its commands.
  doc.defaultView.addEventListener('blur', close, { signal: controller.signal });
  // Native Escape and browser UI can also end fullscreen independently.
  doc.addEventListener('fullscreenchange', close, capture);
  doc.addEventListener('webkitfullscreenchange', close, capture);
  let consumeEscape = false;
  doc.addEventListener('keyup', e => {
    if (e.key !== 'Escape' || !consumeEscape) return;
    consumeEscape = false;
    e.stopPropagation();
  }, capture);
  doc.addEventListener('keydown', e => {
    if (e.key === 'Escape' && (fullscreen() || (consumeEscape && e.repeat))) {
      e.preventDefault();
      e.stopPropagation();
      consumeEscape = true;
      close();
      if (!e.repeat) toggleFullscreen();
      return;
    }
    if (!open && (!e.altKey || doc.querySelector('dialog[open]'))) return;
    const key = e.key.toLowerCase();
    const enabled = roots.filter(b => !b.disabled);
    const mnemonic = e.altKey && enabled.find(b => b.dataset.mnemonic === key);
    if (!open && !mnemonic) return;
    e.preventDefault();
    e.stopPropagation();
    const commands = () => [...open.popup.querySelectorAll('button:enabled')];
    if (mnemonic || key === 'arrowright' || key === 'arrowleft') {
      const direction = key === 'arrowleft' ? -1 : 1;
      const next = mnemonic || enabled[(enabled.indexOf(open.root) + direction + enabled.length) % enabled.length];
      if (open?.root !== next) next.click();
      commands()[0]?.focus();
    } else if (key === 'escape' || key === 'tab' || key === 'alt') {
      close();
      host.canvas.focus({ preventScroll: true });
    } else {
      const choices = commands();
      const i = choices.indexOf(doc.activeElement);
      if (key === 'arrowdown') choices[(i + 1) % choices.length]?.focus();
      else if (key === 'arrowup') choices[i <= 0 ? choices.length - 1 : i - 1]?.focus();
      else if (key === 'enter' || key === ' ') choices[i]?.click();
      else choices.find(b => b.dataset.mnemonic === key)?.click();
    }
  }, capture);

  return () => {
    close();
    controller.abort();
    observer.disconnect();
    bar.remove();
    stage.classList.remove('has-menu');
  };
}

export function menuImports(host) {
  const { dv } = host;
  const menus = new Map();
  const system = 1;
  menus.set(system, [0xf000, 0xf010, 0xf020, 0xf120].map(id => ({ id, flags: 0, children: [] })));
  let next = 1, current = 0, detach;
  host.menuOpen = false;
  host.closeMenus = () => {
    current = 0;
    detach?.();
    detach = null;
  };

  function find(menu, id, flags = 0) {
    const items = menus.get(menu) ?? [];
    if (flags & BY_POSITION) return items[id];
    for (const item of items) {
      if (item.id === id) return item;
      const child = item.children.find(c => c.id === id);
      if (child) return child;
    }
  }

  function draw() {
    detach?.();
    detach = current && host.canvas?.parentElement ? attachBar(host, menus.get(current)) : null;
    return 1;
  }

  function update(menu, id, flags, mask) {
    const item = find(menu, id, flags);
    if (!item) return 0xffffffff;
    const previous = item.flags & mask;
    item.flags = (item.flags & ~mask) | (flags & mask);
    // Child commands are rebuilt from the current flags each time a menu opens.
    if (menu === current && item.children.length && previous !== (flags & mask)) draw();
    return previous;
  }

  return {
    LoadMenuA(instance, id) {
      const p = host.resource(4, id);
      if (!p) return 0;
      menus.set(++next, decodeMenu(dv, p));
      return next;
    },
    SetMenu(hwnd, menu) {
      if (menu && !menus.has(menu)) return 0;
      current = menu;
      draw();
      // Windows sends WM_SIZE when the non-client area changes. Keep the
      // entire logical client rectangle, with the menu above the canvas.
      host.post(5, 2, 640 | (480 << 16));
      return 1;
    },
    GetSystemMenu(hwnd, revert) { return revert ? 0 : system; },
    CheckMenuItem(menu, item, flags) { return update(menu, item, flags, CHECKED); },
    EnableMenuItem(menu, item, flags) { return update(menu, item, flags, DISABLED); },
    ModifyMenuA(menu, item, flags, id, p) {
      const entry = find(menu, item, flags);
      if (!entry) return 0;
      Object.assign(entry, { id, flags, label: host.str(p) });
      return 1;
    },
    DrawMenuBar(hwnd) { return draw(); },
    DestroyMenu(menu) {
      if (menu === current) host.closeMenus();
      return +menus.delete(menu);
    },
    LoadAcceleratorsA(instance, id) { return host.resource(9, id); },
    TranslateAcceleratorA(hwnd, table, msg) {
      const type = dv.getUint32(msg + 4, true);
      if (!table || (type !== 0x100 && type !== 0x104)) return 0;
      const key = dv.getUint32(msg + 8, true);
      const { alt, shift, ctrl } = host.modifiers ?? {};
      const modifiers = (alt ? 16 : 0) | (ctrl ? 8 : 0) | (shift ? 4 : 0);
      for (let p = table; ; p += 8) {
        const flags = dv.getUint16(p, true);
        if ((flags & 28) === modifiers && dv.getUint16(p + 2, true) === key) {
          const id = dv.getUint16(p + 4, true);
          const root = menus.get(current)?.find(item => item.children.some(c => c.id === id));
          if (!((root?.flags | find(current, id)?.flags) & DISABLED)) host.post(0x111, 0x10000 | id, 0);
          return 1;
        }
        if (flags & END) return 0;
      }
    },
  };
}

