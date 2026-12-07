import { AsyncLocalStorage } from 'node:async_hooks';
import { KM } from './km.js';

const als = new AsyncLocalStorage();
export const DEFAULT_LANG = 'km';
export const runWithLang = (lang, fn) => als.run(lang, fn);
export const getLang = () => als.getStore() || DEFAULT_LANG;

/** Translate an English template; {0}, {1}... are replaced by args. */
export function tr(tpl, ...args) {
  const s = getLang() === 'km' ? (KM[tpl] ?? tpl) : tpl;
  return s.replace(/\{(\d+)\}/g, (_, i) => args[i]);
}
