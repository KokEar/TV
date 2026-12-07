import { readFileSync } from 'node:fs';
import { html, raw } from './views.js';
import { tr, getLang } from './i18n.js';

const CLIENT = readFileSync(new URL('./picker.client.js', import.meta.url), 'utf8');

const CSS = `
.rp-btn{background:#fff;color:var(--ink);border:1px solid #cbd1db;width:100%;text-align:left;padding:8px 10px}
.card.inline:has(#rp){position:relative}
.rp-pop{position:absolute;z-index:20;top:calc(100% - 6px);left:16px;max-width:calc(100% - 32px);background:#fff;border:1px solid var(--line);border-radius:12px;box-shadow:0 10px 30px rgba(16,24,40,.18);display:flex;min-width:300px}
.rp-pop[hidden]{display:none}
.rp-presets{display:flex;flex-direction:column;gap:2px;padding:12px 8px;border-right:1px solid var(--line);min-width:150px}
.rp-presets button{background:none;color:var(--ink);text-align:left;padding:9px 12px;border-radius:8px}
.rp-presets button:hover{background:#f0f2f6}.rp-presets button.on{background:var(--acc);color:#fff}
.rp-body{padding:12px 16px}.rp-cals{display:flex;gap:28px}.rp-m{width:252px}
.rp-cals{position:relative}.rp-nav{position:absolute;right:0;top:-4px;display:flex}.rp-nav button{background:none;color:var(--mut);padding:2px 10px;font-size:22px;line-height:1}.rp-nav button:hover{color:var(--ink)}
.rp-mh{font-weight:600;margin-bottom:8px}
.rp-g{display:grid;grid-template-columns:repeat(7,1fr);row-gap:2px}
.rp-wd{font-size:12px;color:var(--mut);text-align:center;padding:4px 0}
.rp-d{background:none;color:var(--ink);padding:0;height:34px;border-radius:0;text-align:center;line-height:34px;font-size:14px}
.rp-d.out{color:#b5bac4}button.rp-d:hover{background:#e8ebf2}
.rp-d.in{background:#f0f2f6}.rp-d.sel,.rp-d.sel:hover{background:var(--acc);color:#fff;border-radius:8px}
.rp-d.today{text-decoration:underline;text-underline-offset:3px}
.rp-foot{display:flex;justify-content:flex-end;gap:8px;margin-top:10px}.rp-foot button[disabled]{opacity:.45;cursor:not-allowed}
@media(max-width:760px){.rp-pop{flex-direction:column;left:0;right:0}.rp-presets{flex-direction:row;flex-wrap:wrap;border-right:0;border-bottom:1px solid var(--line);min-width:0}
.rp-m2{display:none}.rp-m{width:100%}.rp-cals{gap:0}.rp-pop{left:8px;right:8px;max-width:none}}
`;

/** Renders the range-picker control; it owns the hidden `from`/`to` inputs of the surrounding form. */
export function rangePicker(from, to) {
  const cfg = {
    loc: (getLang() === 'km' ? 'km' : 'en-US') + '-u-nu-latn',
    l: {
      all: tr('All dates'), cancel: tr('Cancel'), ok: tr('Select range'),
      today: tr('Today'), week: tr('This Week'), month: tr('This Month'), last3: tr('Last 3 Months'),
      last6: tr('Last 6 Months'), ytd: tr('Year to Date'), year: tr('This Year'), custom: tr('Custom'),
    },
  };
  if (getLang() === 'km') {
    cfg.months = ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'];
    cfg.wdays = ['អា', 'ច', 'អ', 'ពុ', 'ព្រ', 'សុ', 'ស']; // Sun..Sat
  }
  return html`<style>${raw(CSS)}</style>
<div class="rp" id="rp" data-cfg="${JSON.stringify(cfg)}">
  <label>${tr('Date range')}</label>
  <input type="hidden" name="from" value="${from}"><input type="hidden" name="to" value="${to}">
  <button type="button" class="rp-btn">${from && to ? from + ' → ' + to : tr('All dates')}</button>
  <div class="rp-pop" hidden></div>
</div>
<script>${raw(CLIENT.replace(/<\/script/gi, '<\\/script'))}</script>`;
}
