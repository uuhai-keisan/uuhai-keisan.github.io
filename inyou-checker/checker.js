// 引用チェッカー: 下書きの「」の中身が、原文にそのまま入っているかを文字で探す。
// 貼った文章は、この端末の中だけで処理する(送信しない・URLに載せない・保存しない)。
// 比べ方: 空白・改行・見えない文字は無視し、Unicodeの書き方(NFC)をそろえる。全角・半角は変えず、読点・助詞も一字ずつ比べる。意味・文脈・訳は見ない。
(function (root) {
  'use strict';
  const INVISIBLE = /[\s​-‏⁠­\u0085᠎﻿]+/g;
  const COMBINING = /[̀-゙゚ͯ︀-️]/;
  // 先に見えない文字を消してから、NFCでそろえる(逆だと「か+見えない文字+濁点」が1文字にまとまらない)
  const squeeze = (s) => String(s).replace(INVISIBLE, '').normalize('NFC');
  const cpLen = (s) => Array.from(s).length;
  const SHORT = 4;          // この字数以下は偶然の一致が多いので「短い」と注意する
  const MAX_DIFF = 400;     // 差分を出す引用の長さの上限(文字)
  const MAX_CELLS = 4e7;    // 近い箇所を探す計算の上限(引用の長さ × 原文の長さ)
  const BUDGET_CELLS = 2.5e8; // 1回の照合で、近い箇所を探すのに使う計算の合計の上限
  const ELLIPSIS = /…|\.{3}|・・・|[(（]中略[)）]|[\[［]…[\]］]/;

  // 最長の共通部分(連続した文字)を探す。a・s は1文字ずつの配列
  function longestCommon(a, s) {
    let best = { len: 0, aStart: 0, sStart: 0 };
    let prev = new Int32Array(s.length + 1);
    let cur = new Int32Array(s.length + 1);
    for (let i = 1; i <= a.length; i++) {
      const ai = a[i - 1];
      for (let j = 1; j <= s.length; j++) {
        if (ai === s[j - 1]) {
          const v = prev[j - 1] + 1;
          cur[j] = v;
          if (v > best.len) best = { len: v, aStart: i - v, sStart: j - v };
        } else cur[j] = 0;
      }
      const t = prev; prev = cur; cur = t;
    }
    return best;
  }

  // 文字単位の差分。same=両方にある、del=引用にだけある、add=原文にだけある
  function diff(a, b) {
    const n = a.length, m = b.length;
    const w = m + 1;
    const dp = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    const ops = [];
    const push = (t, ch) => {
      const last = ops[ops.length - 1];
      if (last && last.t === t) last.s += ch; else ops.push({ t, s: ch });
    };
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { push('same', a[i]); i++; j++; }
      else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { push('del', a[i]); i++; }
      else { push('add', b[j]); j++; }
    }
    while (i < n) push('del', a[i++]);
    while (j < m) push('add', b[j++]);
    return ops;
  }

  // 窓を広めに取った余り(両端の「原文にだけある文字」)を落とす。本物の差(引用側の削除と隣り合う追加)は、削除と同じ字数だけ残す
  function trimEdges(ops) {
    const o = ops.map((x) => ({ t: x.t, s: x.s }));
    if (o.length && o[0].t === 'add') o.shift();
    else if (o.length > 1 && o[0].t === 'del' && o[1].t === 'add') {
      const n = cpLen(o[0].s), a = Array.from(o[1].s);
      if (a.length > n) o[1].s = a.slice(a.length - n).join('');
    }
    const L = o.length;
    if (L && o[L - 1].t === 'add') {
      if (L > 1 && o[L - 2].t === 'del') {
        const n = cpLen(o[L - 2].s), a = Array.from(o[L - 1].s);
        o[L - 1].s = a.slice(0, n).join('');
      } else o.pop();
    }
    return o;
  }

  function nearest(q, srcArr, budget) {
    if (!srcArr.length) return null;
    const qa = Array.from(q);
    const cells = qa.length * srcArr.length;
    if (cells > MAX_CELLS || cells > budget.left) return { skipped: true };
    budget.left -= cells;
    const best = longestCommon(qa, srcArr);
    if (best.len < Math.max(2, Math.ceil(qa.length * 0.3))) return null;
    const pad = Math.max(3, Math.ceil(qa.length * 0.25));
    const ws = Math.max(0, best.sStart - best.aStart - pad);
    const we = Math.min(srcArr.length, best.sStart + (qa.length - best.aStart) + pad);
    const win = srcArr.slice(ws, we);
    if (qa.length > MAX_DIFF) return { window: win.join(''), ops: null };
    return { window: win.join(''), ops: trimEdges(diff(qa, win)) };
  }

  // 「」の取り出し。入れ子は外側全体を1件にする。閉じていない・対応のない括弧は数えて警告する(黙って捨てない)
  function extract(text) {
    const t = String(text);
    const quotes = [];
    let depth = 0, start = -1, nested = 0, stray = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (c === '「') { if (depth === 0) start = i; depth++; if (depth === 2) nested++; }
      else if (c === '」') {
        if (depth === 0) stray++;
        else { depth--; if (depth === 0) quotes.push(t.slice(start + 1, i)); }
      }
    }
    const unclosedText = depth > 0 ? t.slice(start + 1, start + 21) : '';
    const dq = (t.match(/["＂]/g) || []).length;
    const other = (t.match(/[『“｢〝]/g) || []).length + Math.floor(dq / 2);
    return { quotes, nested, stray, unclosed: depth > 0, unclosedText, other };
  }

  function hasCleanMatch(src, q) {
    let from = 0;
    for (;;) {
      const i = src.indexOf(q, from);
      if (i < 0) return false;
      const next = src[i + q.length];
      if (next === undefined || !COMBINING.test(next)) return true;
      from = i + 1;
    }
  }

  // draft: 下書き全文、source: 原文全文 → { total, quotes: [{ text, found, short, near }], warnings }
  function compare(draft, source) {
    const src = squeeze(source);
    const ex = extract(String(draft).normalize('NFC'));
    const budget = { left: BUDGET_CELLS };
    let srcArr = null;
    const quotes = [];
    let empty = 0, ellipsis = 0;
    for (const raw of ex.quotes) {
      const q = squeeze(raw);
      if (!q) { empty++; continue; }
      if (ELLIPSIS.test(raw)) ellipsis++;
      const found = hasCleanMatch(src, q);
      let near = null;
      if (!found) {
        if (!srcArr) srcArr = Array.from(src);
        near = nearest(q, srcArr, budget);
      }
      quotes.push({ text: q, found, short: cpLen(q) <= SHORT, near });
    }
    return {
      total: quotes.length,
      quotes,
      warnings: { nested: ex.nested, stray: ex.stray, unclosed: ex.unclosed, unclosedText: ex.unclosedText, empty, other: ex.other, ellipsis },
    };
  }

  root.CHECKER = { compare, squeeze };

  // ---- 画面の部分(ページにフォームがあるときだけ動く) ----
  if (typeof document === 'undefined') return;
  const form = document.getElementById('checker-form');
  if (!form) return;
  const $ = (id) => document.getElementById(id);
  const box = $('checker-result');
  const body = $('checker-body');
  const heading = $('checker-result-h');
  const MAXLEN = 200000;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  function renderDiff(ops, side) {
    const line = el('span', 'diff-line');
    for (const o of ops) {
      if (o.t === 'same') line.append(o.s);
      else if (o.t === side) {
        const m = el('mark', 'diff-mark');
        m.append(el('span', 'sr-only', '【違う文字】'), o.s);
        line.append(m);
      }
    }
    return line;
  }

  function showBox() {
    box.hidden = false;
    heading.focus({ preventScroll: true });
    box.scrollIntoView({ block: 'start' });
  }

  function showErrors(messages, fields) {
    body.replaceChildren();
    const ul = el('ul', 'checker-errors');
    for (const m of messages) ul.append(el('li', '', '入力エラー: ' + m));
    body.append(ul);
    for (const f of fields) f.setAttribute('aria-invalid', 'true');
    showBox();
    fields[0].focus();
  }

  function warningList(res, draft, source) {
    const w = res.warnings;
    const items = [];
    if (draft.length >= MAXLEN || source.length >= MAXLEN) items.push('下書きか原文が上限の20万字に達しています。それより後ろは貼れていないので、引用が原文の後半にあると不一致になります。');
    if (w.unclosed) items.push(`閉じていない「「」があります(「${w.unclosedText}…」から後ろ)。その部分は照合していません。`);
    if (w.stray) items.push(`対応する「「」がない「」」が${w.stray}個あります。前後の引用が意図どおりに取り出せていないかもしれません。`);
    if (w.nested) items.push(`入れ子の「」が${w.nested}か所あります。外側の「」全体を1件として、内側の「」の文字も含めて照合しています。`);
    if (w.empty) items.push(`中身が空の「」が${w.empty}個ありました(数えていません)。`);
    if (w.other) items.push(`「」以外の括弧(『』・"…"・“”など)が${w.other}個ありました。これらは照合していません。「」に書き換えると調べられます。`);
    if (w.ellipsis) items.push(`省略記号(…・(中略)など)を含む引用が${w.ellipsis}件あります。省略した部分は原文と合わないので、不一致になります。`);
    if (!items.length) return null;
    const ul = el('ul', 'checker-warn');
    for (const t of items) ul.append(el('li', '', t));
    return ul;
  }

  function render(res, draft, source) {
    body.replaceChildren();
    const warn = warningList(res, draft, source);
    if (!res.total) {
      body.append(el('p', 'checker-empty', '「」で囲んだ引用が、下書きに見つかりませんでした。引用を「」で囲んで、もう一度試してください。'));
      if (warn) body.append(warn);
      showBox();
      return;
    }
    const ng = res.quotes.filter((q) => !q.found);
    const ok = res.total - ng.length;
    const shortOk = res.quotes.filter((q) => q.found && q.short).length;
    body.append(el('p', 'checker-summary' + (ng.length ? ' is-ng' : ''),
      `「」の引用 ${res.total}件のうち、原文にそのまま入っていたのは${ok}件、入っていなかったのは${ng.length}件です。`));
    if (warn) body.append(warn);
    if (shortOk) body.append(el('p', 'checker-note', `一致のうち${shortOk}件は${SHORT}字以下の短い語です。偶然の一致が多いので、安心の材料にしないでください。`));
    body.append(el('p', 'checker-note', '比べる前に空白と改行を取り除くので、表示でも詰めています。不一致の印(黄色の背景と波線)は、片方にしかない文字です。意味が同じ言い換えかどうかは、自分の目で確かめてください。'));
    const ol = el('ol', 'checker-list');
    const order = res.quotes.map((q, i) => ({ q, i })).sort((a, b) => (a.q.found - b.q.found) || (a.i - b.i));
    for (const { q, i } of order) {
      const li = el('li', 'checker-item ' + (q.found ? 'is-ok' : 'is-ng'));
      const head = el('p', 'checker-head');
      head.append(el('strong', 'checker-badge', q.found ? (q.short ? '一致(短い語)' : '一致') : '不一致'), ` ${i + 1}件目`);
      li.append(head);
      if (q.found) li.append(el('p', 'checker-quote', '「' + q.text + '」'));
      else if (q.near && q.near.ops) {
        const p1 = el('p', 'checker-quote'); p1.append('下書き: 「', renderDiff(q.near.ops, 'del'), '」');
        const p2 = el('p', 'checker-quote'); p2.append('原文の近い箇所: 「', renderDiff(q.near.ops, 'add'), '」');
        li.append(p1, p2);
      } else if (q.near && q.near.window) {
        li.append(el('p', 'checker-quote', '下書き: 「' + q.text + '」'), el('p', 'checker-quote', '原文の近い箇所: 「' + q.near.window + '」'),
          el('p', 'checker-note', '引用が長いので、印は付けません。2つを見比べてください。'));
      } else if (q.near && q.near.skipped) {
        li.append(el('p', 'checker-quote', '「' + q.text + '」'), el('p', 'checker-note', '引用が長いか、不一致の件数が多いため、近い箇所は探していません。'));
      } else {
        li.append(el('p', 'checker-quote', '「' + q.text + '」'), el('p', 'checker-note', '原文に、近い箇所が見つかりませんでした。'));
      }
      ol.append(li);
    }
    body.append(ol);
    showBox();
    if (window.gtag) window.gtag('event', 'checker_run', { page_path: location.pathname, quotes: res.total, mismatches: ng.length });
  }

  const draftEl = $('in-draft'), sourceEl = $('in-source'), runBtn = $('checker-run');
  for (const f of [draftEl, sourceEl]) f.addEventListener('input', () => f.removeAttribute('aria-invalid'));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const draft = draftEl.value, source = sourceEl.value;
    const msgs = [], fields = [];
    if (!draft.trim()) { msgs.push('「下書き」の欄が空です。'); fields.push(draftEl); }
    if (!source.trim()) { msgs.push('「原文」の欄が空です。'); fields.push(sourceEl); }
    if (msgs.length) { showErrors(msgs, fields); return; }
    runBtn.disabled = true;
    const label = runBtn.textContent;
    runBtn.textContent = '照合中…';
    setTimeout(() => {
      try { render(compare(draft, source), draft, source); }
      finally { runBtn.disabled = false; runBtn.textContent = label; }
    }, 30);
  });

  $('checker-sample').addEventListener('click', () => {
    draftEl.value = '公式ページには「この機能は、オンとオフを設定で切り替えられます」と書かれています。さらに「保存は自動で行われます」とも書かれています。';
    sourceEl.value = 'この機能は、オンとオフを設定から切り替えられます。保存は自動で行われます。';
    draftEl.removeAttribute('aria-invalid'); sourceEl.removeAttribute('aria-invalid');
    runBtn.focus();
  });

  $('checker-clear').addEventListener('click', () => {
    if ((draftEl.value || sourceEl.value) && !confirm('貼った文章を、下書き・原文とも消します。よろしいですか?')) return;
    draftEl.value = ''; sourceEl.value = '';
    draftEl.removeAttribute('aria-invalid'); sourceEl.removeAttribute('aria-invalid');
    body.replaceChildren(); box.hidden = true;
    draftEl.focus();
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
