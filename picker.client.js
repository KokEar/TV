// Browser-side date-range picker, kept as a JS string so it is bundled with the server (no runtime file reads).
export default String.raw`// Date-range picker: preset list + two-month calendar. Progressive: falls back to nothing
// if JS is off (the hidden from/to inputs still carry the current filter).
(function () {
  const root = document.getElementById('rp');
  if (!root) return;
  const cfg = JSON.parse(root.dataset.cfg), L = cfg.l;
  const form = root.closest('form');
  const inFrom = form.querySelector('[name=from]'), inTo = form.querySelector('[name=to]');
  const btn = root.querySelector('.rp-btn'), pop = root.querySelector('.rp-pop');
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parse = (s) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const day = (y, m, d) => new Date(y, m, d);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const Y = today.getFullYear(), M = today.getMonth(), D = today.getDate();
  const sameDay = (a, b) => a && b && fmt(a) === fmt(b);

  const PRESETS = [
    ['today', () => [today, today]],
    ['week', () => { const s = day(Y, M, D - today.getDay()); return [s, day(Y, M, D - today.getDay() + 6)]; }],
    ['month', () => [day(Y, M, 1), day(Y, M + 1, 0)]],
    ['last3', () => [day(Y, M - 3, D), today]],
    ['last6', () => [day(Y, M - 6, D), today]],
    ['ytd', () => [day(Y, 0, 1), today]],
    ['year', () => [day(Y, 0, 1), day(Y, 11, 31)]],
    ['custom', null],
  ];

  let applied = { s: parse(inFrom.value), e: parse(inTo.value) };
  let draft, view, active;

  // Names come from the server for Khmer (headless/limited ICU builds lack km data); Intl otherwise.
  const monthName = (d) => cfg.months ? cfg.months[d.getMonth()] + ' ' + d.getFullYear() : new Intl.DateTimeFormat(cfg.loc, { month: 'long', year: 'numeric' }).format(d);
  const wdays = cfg.wdays || Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(cfg.loc, { weekday: 'short' }).format(new Date(2023, 0, 1 + i)));

  function label() {
    if (applied.s && applied.e) return sameDay(applied.s, applied.e) ? fmt(applied.s) : fmt(applied.s) + ' → ' + fmt(applied.e);
    return L.all;
  }
  btn.textContent = label();

  function detect() {
    if (!draft.s) return null;
    for (const [k, fn] of PRESETS) if (fn) { const [s, e] = fn(); if (sameDay(s, draft.s) && sameDay(e, draft.e)) return k; }
    return 'custom';
  }

  function monthHtml(first) {
    const y = first.getFullYear(), m = first.getMonth();
    const lead = first.getDay(), n = new Date(y, m + 1, 0).getDate();
    let h = '<div class="rp-mh">' + monthName(first) + '</div><div class="rp-g">';
    for (const w of wdays) h += '<span class="rp-wd">' + w + '</span>';
    for (let i = lead; i > 0; i--) h += '<span class="rp-d out">' + new Date(y, m, 1 - i).getDate() + '</span>';
    for (let d = 1; d <= n; d++) {
      const dt = new Date(y, m, d), cls = ['rp-d'];
      if (draft.s && draft.e && dt >= draft.s && dt <= draft.e) cls.push('in');
      if (sameDay(dt, draft.s) || sameDay(dt, draft.e)) cls.push('sel');
      if (sameDay(dt, today)) cls.push('today');
      h += '<button type="button" class="' + cls.join(' ') + '" data-d="' + fmt(dt) + '">' + d + '</button>';
    }
    const trail = (7 - ((lead + n) % 7)) % 7;
    for (let i = 1; i <= trail; i++) h += '<span class="rp-d out">' + i + '</span>';
    return h + '</div>';
  }

  function render() {
    active = detect();
    const next = new Date(view.getFullYear(), view.getMonth() + 1, 1);
    pop.innerHTML =
      '<div class="rp-presets">' + PRESETS.map(([k]) => '<button type="button" data-p="' + k + '" class="' + (k === active ? 'on' : '') + '">' + L[k] + '</button>').join('') + '</div>' +
      '<div class="rp-body"><div class="rp-cals">' +
        '<div class="rp-nav"><button type="button" data-n="-1" aria-label="prev">‹</button><button type="button" data-n="1" aria-label="next">›</button></div>' +
        '<div class="rp-m">' + monthHtml(view) + '</div><div class="rp-m rp-m2">' + monthHtml(next) + '</div>' +
      '</div><div class="rp-foot"><button type="button" class="sec" data-a="cancel">' + L.cancel + '</button>' +
      '<button type="button" data-a="ok"' + (draft.s ? '' : ' disabled') + '>' + L.ok + '</button></div></div>';
  }

  function open() {
    draft = { s: applied.s, e: applied.e };
    view = new Date((draft.s || today).getFullYear(), (draft.s || today).getMonth(), 1);
    render(); pop.hidden = false;
  }
  const close = () => { pop.hidden = true; };

  btn.addEventListener('click', () => (pop.hidden ? open() : close()));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  // composedPath: pop re-renders on click, so e.target may already be detached
  document.addEventListener('click', (e) => { if (!e.composedPath().includes(root)) close(); });

  pop.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.d) {
      const d = parse(t.dataset.d);
      if (!draft.s || draft.e) draft = { s: d, e: null };
      else if (d < draft.s) draft = { s: d, e: draft.s };
      else draft.e = d;
    } else if (t.dataset.p) {
      const fn = PRESETS.find(([k]) => k === t.dataset.p)[1];
      if (fn) { const [s, e] = fn(); draft = { s, e }; view = new Date(s.getFullYear(), s.getMonth(), 1); }
    } else if (t.dataset.n) {
      view = new Date(view.getFullYear(), view.getMonth() + +t.dataset.n, 1);
    } else if (t.dataset.a === 'cancel') { return close(); }
    else if (t.dataset.a === 'ok') {
      if (!draft.s) return;
      applied = { s: draft.s, e: draft.e || draft.s };
      inFrom.value = fmt(applied.s); inTo.value = fmt(applied.e);
      return form.submit();
    }
    render();
  });
})();`;
