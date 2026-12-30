// Small browser test double for the standalone build. A button gains focus
// between pointerdown and click. If a blur handler removes it in the meantime,
// it can no longer receive the click.
import assert from 'node:assert/strict';

class Events {
  listeners = [];
  addEventListener(type, fn, options = {}) {
    const listener = { type, fn, capture: !!options.capture };
    this.listeners.push(listener);
    options.signal?.addEventListener('abort', () => {
      this.listeners = this.listeners.filter(item => item !== listener);
    }, {once: true});
  }
  removeEventListener(type, fn) {
    this.listeners = this.listeners.filter(item => item.type !== type || item.fn !== fn);
  }
  dispatch(type, event = {}, captureOnly = false) {
    event.type = type;
    event.preventDefault = () => { event.defaultPrevented = true; };
    event.stopPropagation = () => { event.stopped = true; };
    for (const item of this.listeners) {
      if (item.type === type && (!captureOnly || item.capture)) item.fn(event);
    }
    return event;
  }
}

class Element extends Events {
  constructor(tag, doc) {
    super();
    this.tag = tag;
    this.ownerDocument = doc;
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.textContent = '';
    this.classList = new Set();
    this.classList.remove = this.classList.delete;
  }
  get clientWidth() { return this.ownerDocument.width; }
  getBoundingClientRect() {
    return { left: 31, top: 42, width: this.clientWidth, height: this.clientWidth * 3/4 };
  }
  getContext() { return this.ownerDocument.display; }
  toDataURL() { return 'data:,'; }
  setPointerCapture() {}
  append(...children) {
    for (const child of children) {
      if (typeof child === 'string') this.textContent += child;
      else {
        child.parentElement = this;
        this.children.push(child);
      }
    }
  }
  setAttribute(name, value) { this[name] = value; }
  replaceChildren() { this.children = []; this.textContent = ''; }
  remove() {
    const parent = this.parentElement;
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parentElement = null;
  }
  contains(node) { return node === this || this.children.some(el => el.contains(node)); }
  find(match) {
    if (match(this)) return this;
    for (const child of this.children) {
      const found = child.find(match);
      if (found) return found;
    }
  }
  querySelector(name) {
    return this.find(el => el.classList.has(name.slice(1)) || el.className === name.slice(1));
  }
  querySelectorAll(selector) {
    assert.equal(selector, 'button:enabled');
    return this.children.filter(el => el.tag === 'button' && !el.disabled);
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {
    const doc = this.ownerDocument;
    if (doc.activeElement && doc.activeElement !== this) {
      // Element blur does not bubble, but window capture listeners see it.
      doc.defaultView.dispatch('blur', { target: doc.activeElement }, true);
    }
    doc.activeElement = this;
  }
  click() { if (!this.disabled) this.onclick?.(); }
}

export function menuDocument(display) {
  const doc = new Events();
  doc.defaultView = new Events();
  doc.defaultView.innerHeight = 900;
  doc.width = 960;
  doc.display = display;
  doc.createElement = tag => new Element(tag, doc);
  const stage = doc.createElement('main');
  const canvas = doc.createElement('canvas');
  stage.append(canvas);
  function press(el) {
    assert.ok(el && !el.disabled && stage.contains(el), 'expected an enabled control');
    const e = doc.dispatch('pointerdown', { target: el });
    if (e.defaultPrevented) return;
    el.focus();
    assert.ok(stage.contains(el), 'control was removed on focus transfer before click');
    el.click();
  }
  function choose(title, command) {
    const menu = stage.find(el => el.role === 'menubar');
    assert.ok(menu, 'expected the game menubar');
    press(menu.children.find(el => el.dataset.mnemonic === title));
    const popup = stage.find(el => el.role === 'menu');
    const item = popup.children.find(el => el.dataset.mnemonic === command);
    press(item);
    assert.ok(!stage.contains(popup));
    return item;
  }
  return { doc, stage, canvas, press, choose };
}

export function mockFullscreen(doc, stage, {supported = true, denied = false} = {}) {
  doc.documentElement = doc.createElement('html');
  doc.documentElement.append(stage);
  doc.fullscreenElement = null;
  doc.fullscreenEnabled = supported;
  function change(element) {
    doc.fullscreenElement = element;
    doc.dispatch('fullscreenchange');
  }
  if (supported) {
    doc.documentElement.requestFullscreen = async () => {
      if (denied) throw new Error('Denied');
      change(doc.documentElement);
    };
    doc.exitFullscreen = async () => change(null);
  }
  return change;
}
