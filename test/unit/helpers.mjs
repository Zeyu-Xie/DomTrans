/*
 * Helpers for the unit tests (node --test test/unit/).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../extension');

/**
 * Runs classic (non-module) extension scripts in a fresh context, the way
 * Chrome runs content scripts, and returns that context's global object.
 * Values from the context live in another realm: compare arrays with
 * `[...value]` / `plain(value)`, not directly.
 */
export function loadClassic(files, globals = {}) {
  const context = vm.createContext({ console, setTimeout, clearTimeout, ...globals });
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(EXT, file), 'utf8'), context, { filename: file });
  }
  return context;
}

/** Copies a value from another realm into plain objects of this one. */
export const plain = (value) => JSON.parse(JSON.stringify(value));

/** Lets pending promise callbacks run. */
export const flush = () => new Promise((resolve) => setImmediate(resolve));

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A manual clock for code that takes `now` and `setTimer`. */
export class FakeClock {
  now = 0;
  #timers = [];

  read = () => this.now;

  setTimer = (fn, ms) => {
    this.#timers.push({ at: this.now + Math.max(0, ms), fn });
  };

  /** Moves time forward, running due timers in order and letting promises settle after each. */
  async advance(ms) {
    const end = this.now + ms;
    await flush();
    for (;;) {
      this.#timers.sort((a, b) => a.at - b.at);
      const next = this.#timers[0];
      if (!next || next.at > end) break;
      this.#timers.shift();
      this.now = next.at;
      next.fn();
      await flush();
      await flush();
    }
    this.now = end;
    await flush();
  }
}

/** chrome.storage-like area kept in memory. */
export function memoryStorage() {
  const data = {};
  return {
    data,
    async get(key) {
      return key in data ? { [key]: structuredClone(data[key]) } : {};
    },
    async set(values) {
      Object.assign(data, structuredClone(values));
    },
  };
}
