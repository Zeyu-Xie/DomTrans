'use strict';

/*
 * DomTrans — settings page.
 *
 * The form is generated from CONFIG_SCHEMA (shared/settings.js): adding a
 * setting there needs no change here, only its label in _locales
 * ("opt_<key>"). Changes apply when saved. "Restore defaults" removes every
 * saved value at once, so the defaults of the installed version apply.
 */

const { CONFIG_KEY, CONFIG_SCHEMA, DEFAULT_CONFIG, sanitizeConfig, configOverrides } = globalThis.DomTransShared;

const STATUS_SHOWN_MS = 3000;

const msg = (key, subs) => chrome.i18n.getMessage(key, subs) || key;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const labelOf = (key) => msg(`opt_${key}`);

/**
 * One entry per setting.
 * @type {Array<{ section: string, key: string, field: object, input: HTMLInputElement, row: HTMLElement, error: HTMLElement | null }>}
 */
const controls = [];
/** The configuration as saved. */
let saved = DEFAULT_CONFIG;
/** Fields whose errors are shown: those the user has finished editing, or all after a failed save. */
const touched = new Set();
let showAllErrors = false;
let messageUntil = 0;
let messageTimer = 0;

// ---- building the form ------------------------------------------------------

function render() {
  for (const [section, fields] of Object.entries(CONFIG_SCHEMA)) {
    const card = el('section', { className: 'card' }, el('h2', { textContent: msg(`optSection_${section}`) }));
    for (const [key, field] of Object.entries(fields)) card.append(renderField(section, key, field));
    $('sections').append(card);
  }
}

function renderField(section, key, field) {
  const id = `opt-${section}-${key}`;
  const label = labelOf(key);

  if (field.type === 'boolean') {
    const input = el('input', { type: 'checkbox', id });
    const slider = el('span', { className: 'slider' });
    slider.setAttribute('aria-hidden', 'true');
    const row = el('label', { className: 'field', htmlFor: id }, el('span', { textContent: label }), el('span', { className: 'switch' }, input, slider));
    controls.push({ section, key, field, input, row, error: null });
    return row;
  }

  const input = el('input', { type: 'number', id, min: field.min, max: field.max, step: 1, inputMode: 'numeric' });
  const error = el('p', { className: 'error', id: `${id}-error`, hidden: true });
  input.setAttribute('aria-describedby', error.id);
  const row = el(
    'div',
    { className: 'field' },
    el('label', { htmlFor: id, textContent: label }),
    el('span', { className: 'control' }, input, el('span', { className: 'unit', textContent: msg(`unit_${field.unit}`) })),
    error
  );
  controls.push({ section, key, field, input, row, error });
  return row;
}

// ---- reading and checking ---------------------------------------------------

const idOf = (c) => `${c.section}.${c.key}`;
const find = (section, key) => controls.find((c) => c.section === section && c.key === key);

function fill(config) {
  for (const c of controls) {
    const value = config[c.section][c.key];
    if (c.field.type === 'boolean') c.input.checked = value;
    else c.input.value = String(value);
  }
}

/** What the form holds: numbers (NaN when not a number) and booleans, by section. */
function readForm() {
  const values = {};
  for (const c of controls) {
    const value = c.field.type === 'boolean' ? c.input.checked : c.input.value.trim() === '' ? NaN : Number(c.input.value);
    (values[c.section] ??= {})[c.key] = value;
  }
  return values;
}

/** @returns {Map<string, string>} field id → what is wrong with it */
function findErrors(values) {
  const errors = new Map();
  for (const c of controls) {
    if (c.field.type !== 'number') continue;
    const { min, max, atLeast } = c.field;
    const value = values[c.section][c.key];
    if (!Number.isInteger(value) || value < min || value > max) {
      errors.set(idOf(c), msg('optionsErrorRange', [String(min), String(max)]));
    } else if (atLeast && value < values[c.section][atLeast]) {
      errors.set(idOf(c), msg('optionsErrorAtLeast', [labelOf(atLeast)]));
    }
  }
  return errors;
}

const isDirty = (values) => controls.some((c) => !Object.is(values[c.section][c.key], saved[c.section][c.key]));

// ---- showing state ----------------------------------------------------------

function refresh() {
  const values = readForm();
  const errors = findErrors(values);
  for (const c of controls) {
    if (!c.error) continue;
    const text = showAllErrors || touched.has(idOf(c)) ? errors.get(idOf(c)) : undefined;
    c.error.hidden = !text;
    c.error.textContent = text ?? '';
    c.row.toggleAttribute('data-invalid', Boolean(text));
    c.input.setAttribute('aria-invalid', String(Boolean(text)));
  }

  // A setting that only matters while another is on is greyed out otherwise.
  for (const c of controls) {
    if (!c.field.requires) continue;
    const on = find(c.section, c.field.requires).input.checked;
    c.input.disabled = !on;
    c.row.classList.toggle('disabled', !on);
  }

  const dirty = isDirty(values);
  $('save').disabled = !dirty;
  if (Date.now() >= messageUntil) setStatus(dirty ? msg('optionsUnsaved') : '');
  return { values, errors, dirty };
}

function setStatus(text, tone = '', showForMs = 0) {
  const status = $('formStatus');
  status.textContent = text;
  if (tone) status.dataset.tone = tone;
  else delete status.dataset.tone;

  clearTimeout(messageTimer);
  messageUntil = showForMs ? Date.now() + showForMs : 0;
  if (showForMs) messageTimer = setTimeout(refresh, showForMs);
}

// ---- actions ----------------------------------------------------------------

async function save(event) {
  event.preventDefault();
  const { values, errors, dirty } = refresh();
  if (!dirty) return;
  if (errors.size) {
    showAllErrors = true;
    refresh();
    setStatus(msg('optionsInvalid'), 'error', STATUS_SHOWN_MS);
    controls.find((c) => errors.has(idOf(c)))?.input.focus();
    return;
  }

  const overrides = configOverrides(values);
  if (Object.keys(overrides).length) await chrome.storage.sync.set({ [CONFIG_KEY]: overrides });
  else await chrome.storage.sync.remove(CONFIG_KEY);
  afterWrite(sanitizeConfig(overrides), msg('optionsSaved'));
}

async function restoreDefaults() {
  await chrome.storage.sync.remove(CONFIG_KEY);
  afterWrite(DEFAULT_CONFIG, msg('optionsResetDone'));
}

function afterWrite(config, message) {
  saved = config;
  fill(saved);
  touched.clear();
  showAllErrors = false;
  setStatus(message, 'ok', STATUS_SHOWN_MS);
  refresh();
}

// ---- start --------------------------------------------------------------------

async function init() {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  document.title = msg('optionsTitle');
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = msg(node.dataset.i18n);
  render();

  const stored = await chrome.storage.sync.get(CONFIG_KEY);
  saved = sanitizeConfig(stored[CONFIG_KEY]);
  fill(saved);
  refresh();

  const form = $('form');
  form.addEventListener('input', () => {
    messageUntil = 0; // an edit replaces any "Saved" message
    refresh();
  });
  form.addEventListener('change', (e) => {
    const c = controls.find((x) => x.input === e.target);
    if (c) touched.add(idOf(c));
    refresh();
  });
  form.addEventListener('submit', save);
  $('reset').addEventListener('click', restoreDefaults);

  // Saved from another tab: follow it, unless there are unsaved edits here.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !(CONFIG_KEY in changes)) return;
    const dirty = isDirty(readForm());
    saved = sanitizeConfig(changes[CONFIG_KEY].newValue);
    if (!dirty) fill(saved);
    refresh();
  });

  window.addEventListener('beforeunload', (e) => {
    if (isDirty(readForm())) e.preventDefault();
  });
}

init();
