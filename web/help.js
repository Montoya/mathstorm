import { request } from './assets.js';

// Windows handled HELP_HELP itself. The disc supplies the other topics,
// their illustrations, the numeric contexts, and the targets of each jump.
const HELP_CONTEXT = 1, HELP_QUIT = 2, HELP_HELP = 4;

export function installHelp(host) {
  let loaded, viewer;
  host.help = (command, data) => {
    if (command === HELP_QUIT) {
      viewer?.close();
      return;
    }
    if (!host.canvas) return;
    if (!viewer) viewer = openHelp(host, () => { viewer = null; });
    const current = viewer;
    loaded ??= request('help.json').then(response => response.json());
    loaded.then(book => {
      if (viewer !== current) return;
      const id = command === HELP_CONTEXT ? book.contexts[data] ?? 0 : 0;
      current.show(book, command === HELP_HELP ? 'guide' : id);
    }, error => {
      loaded = null;
      if (viewer === current) current.error(error);
    });
  };
}

function openHelp(host, onClose) {
  const stage = host.canvas.parentElement;
  const doc = stage.ownerDocument;
  const paused = host.paused;
  host.paused = host.yield = true;
  const history = [];
  let book, page;

  function add(parent, tag, cls, text = '') {
    const el = doc.createElement(tag);
    el.className = cls;
    el.textContent = text;
    parent.append(el);
    return el;
  }
  const overlay = add(stage, 'dialog', 'win-modal');
  overlay.setAttribute('aria-label', 'Help');
  const box = add(overlay, 'section', 'win-dialog tms-help');
  const bar = add(box, 'div', 'win-bar');
  const title = add(bar, 'span', '', 'Help');
  const exit = add(bar, 'button', 'win-close', '×');
  exit.setAttribute('aria-label', 'Close');
  exit.onclick = close;
  const toolbar = add(box, 'div', 'help-toolbar');
  const pane = add(box, 'div', 'help-pane', 'Opening Help…');
  pane.tabIndex = 0;
  function button(text, action) {
    const btn = add(toolbar, 'button', '', text);
    btn.disabled = true;
    btn.onclick = action;
    return btn;
  }
  button('Contents', () => go(0));
  button('Index', () => go('index'));
  const back = button('Back', () => {
    const previous = history.pop();
    render(previous.id, previous.scroll);
  });
  button('How to Use Help', () => go('guide'));

  const resize = () => {
    const bounds = stage.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2 - doc.defaultView.innerHeight / 2;
    box.style.transform = 'translateY(' + y + 'px) scale(' + stage.clientWidth / 640 + ')';
  };
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();
  function close() {
    observer.disconnect();
    overlay.close();
    overlay.remove();
    host.paused = paused;
    onClose();
  }
  overlay.oncancel = event => { event.preventDefault(); close(); };
  overlay.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowLeft')) {
      event.preventDefault();
      back.click();
    }
  };
  overlay.onkeyup = event => event.stopPropagation();

  function go(id) {
    if (page !== undefined && page !== id) history.push({ id: page, scroll: pane.scrollTop });
    render(id, 0);
  }
  function run(parent, item) {
    if (typeof item === 'number') {
      const img = add(parent, 'img', '');
      img.alt = '';
      img.src = 'data:image/png;base64,' + book.images[item];
    } else if (item.link !== undefined) {
      const jump = add(parent, 'button', 'help-link', item.text);
      jump.onclick = () => go(item.link);
    } else add(parent, 'span', 'help-font-' + item.font, item.text);
  }
  function render(id, scroll) {
    page = id;
    back.disabled = !history.length;
    pane.replaceChildren();
    if (id === 'index') {
      add(pane, 'div', 'help-font-3', 'Index');
      const topics = book.topics.map((topic, link) => ({ text: topic.title, link }));
      topics.sort((a, b) => a.text.localeCompare(b.text));
      for (const item of topics) {
        if (item.link && item.text) run(add(pane, 'div', ''), item);
      }
    } else if (id === 'guide') {
      add(pane, 'div', 'help-font-3', 'How to Use Help');
      add(pane, 'p', '', 'Choose Contents to browse the main topics, or Index for an alphabetical list. Click any green underlined text to open that topic.');
      add(pane, 'p', '', 'Choose Back to return to the last topic. To return to the game, click the close button or press Esc.');
    } else {
      const points = halfPoints => halfPoints / 2 + 'pt';
      for (const { cells, left, right, top, columns } of book.topics[id].rows) {
        const row = add(pane, 'div', 'help-row');
        row.style.marginTop = points(top);
        row.style.marginLeft = points(left);
        row.style.marginRight = points(right);
        if (columns.length) {
          row.style.display = 'grid';
          row.style.gridTemplateColumns = columns.map(points).join(' ') + ' 1fr';
        }
        for (const items of cells) {
          const cell = add(row, 'div', '');
          for (const item of items) run(cell, item);
        }
      }
    }
    pane.focus({ preventScroll: true });
    pane.scrollTop = scroll;
  }
  add(overlay, 'style', '', `
    .tms-help { width: 570px; height: 422px; display: flex; flex-direction: column; }
    .help-toolbar { display: flex; gap: 2px; padding: 4px 2px; }
    .help-toolbar button { min-width: 76px; height: 22px; }
    .help-toolbar button:last-child { width: 108px; }
    .help-toolbar button:disabled { color: gray; text-shadow: 1px 1px white; }
    .help-pane {
      flex: 1; background: white; overflow-y: scroll; padding: 10px 12px;
      border: 2px inset; font: 10pt/1.25 Arial, sans-serif; outline: none;
      white-space: pre-wrap; user-select: text; cursor: text;
    }
    .help-row { align-items: center; }
    .help-pane img { vertical-align: middle; image-rendering: pixelated; }
    .help-pane button.help-link {
      color: #008000; background: none; box-shadow: none; padding: 0;
      display: inline; white-space: normal; text-decoration: underline;
      text-align: left; cursor: pointer; outline-offset: 1px;
    }
    .help-font-3, .help-font-4 { font-size: 14pt; font-weight: bold; }
    .help-font-3 { text-decoration: underline; }
    .help-font-6, .help-font-9 { font-weight: bold; }
    .help-font-9, .help-font-11 { font-size: 12pt; }
  `);
  overlay.showModal();
  return {
    close,
    show(content, id) {
      book = content;
      title.textContent = book.title;
      overlay.setAttribute('aria-label', book.title);
      for (const btn of toolbar.children) btn.disabled = false;
      go(id);
    },
    error(error) { pane.textContent = 'Could not open Help. ' + error.message; },
  };
}
