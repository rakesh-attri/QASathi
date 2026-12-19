'use strict';

/**
 * Unit tests for the Electron runner driver's page-side helpers:
 * reading field values (input + read-only record page), labels and
 * toast text, against a minimal fake DOM.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { DRIVER_PAGE_SCRIPT } = require('../dist-electron/services/electron-ui-driver.js');

class El {
  constructor(tag, text = '', children = []) {
    this.tagName = tag.toUpperCase();
    this.textContent = text;
    this.innerText = text;
    this.children = children;
    this.parentElement = null;
    this.value = '';
    this.placeholder = '';
    for (const child of children) child.parentElement = this;
  }
  get all() {
    return this.children.flatMap((c) => [c, ...c.all]);
  }
  querySelectorAll(sel) {
    const wanted = sel.split(',').map((s) => s.trim().toLowerCase());
    return this.all.filter((el) => wanted.some((w) => {
      if (w === '*') return true;
      if (w.startsWith('.')) return (el.className || '').split(' ').includes(w.slice(1));
      if (w.startsWith('[')) return false;
      return el.tagName.toLowerCase() === w;
    }));
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function page(rootChildren) {
  const body = new El('body', '', rootChildren);
  const document = {
    body,
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const ctx = vm.createContext({ document, console });
  vm.runInContext(DRIVER_PAGE_SCRIPT, ctx);
  return ctx;
}

test('readFieldValue reads an input by label', () => {
  const input = new El('input');
  input.value = 'AppRun123';
  const ctx = page([new El('div', '', [new El('label', 'Last Name'), input])]);
  assert.equal(vm.runInContext(`readFieldValue(['Last Name'])`, ctx), 'AppRun123');
});

test('readFieldValue reads read-only record page output text', () => {
  const output = new El('lightning-output-field', 'OrgSaathi App Co 123');
  const row = new El('div', '', [new El('label', 'Company'), output]);
  row.innerText = 'Company OrgSaathi App Co 123';
  const ctx = page([row]);
  assert.equal(vm.runInContext(`readFieldValue(['Company'])`, ctx), 'OrgSaathi App Co 123');
});

test('readFieldValue returns null when field is absent', () => {
  const ctx = page([new El('div', 'Nothing here')]);
  assert.equal(vm.runInContext(`readFieldValue(['Company'])`, ctx), null);
});

test('findLabelElement returns the visible label', () => {
  const ctx = page([new El('div', '', [new El('label', '* Lead Status')])]);
  const text = vm.runInContext(
    `(() => { var el = findLabelElement(['Lead Status', 'Status']); return el ? cleanText(el.textContent) : ''; })()`,
    ctx,
  );
  assert.equal(text, 'Lead Status');
});

test('toastText collects toast/alert text only', () => {
  const toast = new El('div', 'Lead "AppRun123" was created.');
  toast.className = 'slds-notify';
  const ctx = page([new El('div', 'Page body text'), toast]);
  assert.equal(vm.runInContext('toastText()', ctx), 'Lead "AppRun123" was created.');
});
