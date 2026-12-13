// 引用チェッカーの照合を試す。  node _tools/test_checker.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '_src', 'tools', 'inyou-checker', 'checker.js');
const sandbox = {};
sandbox.globalThis = sandbox;
vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox);
const { compare } = sandbox.CHECKER;

let failed = 0, passed = 0;
const check = (name, cond, info) => { if (cond) passed++; else { failed++; console.log(`NG ${name}${info ? ': ' + info : ''}`); } };
const verdict = (r) => r.quotes.map((q) => (q.found ? 'ok' : 'ng')).join(',');

const SRC = 'この機能は、オンとオフを設定から切り替えられます。保存は自動で行われます。';

// 1. そのまま一致
let r = compare('公式は「この機能は、オンとオフを設定から切り替えられます」と書く。', SRC);
check('一致', r.total === 1 && verdict(r) === 'ok');

// 2. 助詞1字(から→で)の違い=不一致、近い箇所と印が出る
r = compare('「この機能は、オンとオフを設定で切り替えられます」', SRC);
check('助詞1字', verdict(r) === 'ng');
const ops = r.quotes[0].near && r.quotes[0].near.ops;
check('助詞1字: 差分あり', !!ops && ops.some((o) => o.t === 'del' && o.s === 'で') && ops.some((o) => o.t === 'add' && o.s === 'から'), JSON.stringify(ops));

// 3. 読点1つの抜け
r = compare('「この機能はオンとオフを設定から切り替えられます」', SRC);
check('読点の抜け', verdict(r) === 'ng');
check('読点の抜け: 印', !!r.quotes[0].near && r.quotes[0].near.ops.some((o) => o.t === 'add' && o.s === '、'));

// 4. 「の」の添加
r = compare('「この機能は、オンとオフの設定から切り替えられます」', SRC);
check('の添加', verdict(r) === 'ng' && r.quotes[0].near.ops.some((o) => o.t === 'del' && o.s === 'の'));

// 5. 空白・改行は無視、全角半角は区別
r = compare('「この機能は、\nオンと オフを設定から切り替えられます」', SRC);
check('空白改行は無視', verdict(r) === 'ok');
r = compare('「ＡＢＣ」', 'ABC');
check('全角半角は別', verdict(r) === 'ng');

// 6. 複数の引用の混在と件数
r = compare('「保存は自動で行われます」と「保存は手動で行われます」', SRC);
check('複数', r.total === 2 && verdict(r) === 'ok,ng');

// 7. 4字以下は「短い」
r = compare('「オン」', SRC);
check('短い語', r.quotes[0].found && r.quotes[0].short);

// 8. 引用なし・原文に近い箇所なし
r = compare('引用はありません', SRC);
check('引用なし', r.total === 0);
r = compare('「まったく別の文章がここに入ります」', SRC);
check('近い箇所なし', verdict(r) === 'ng' && r.quotes[0].near === null);

// 9. 空の「」は数えない
r = compare('「」と「 」', SRC);
check('空の引用', r.total === 0);

// 10. 長い原文でも速い
const big = 'あ'.repeat(150000) + SRC;
const t0 = Date.now();
r = compare('「この機能は、オンとオフを設定で切り替えられます」', big);
check('長い原文(15万字)', verdict(r) === 'ng' && Date.now() - t0 < 3000, `${Date.now() - t0}ms`);


// ---- 11/28 レビューで見つかった穴(5名パネル) ----
// 入れ子の「」: 外側全体を1件にし、内側より後ろも照合する(偽の一致を出さない)
r = compare('「彼は「こんにちは」と叫んだ」', '彼は「こんにちは」と言った。');
check('入れ子: 外側全体', r.total === 1 && verdict(r) === 'ng' && r.warnings.nested === 1);
r = compare('「彼は「こんにちは」と言った」', '彼は「こんにちは」と言った。');
check('入れ子: 同じなら一致', r.total === 1 && verdict(r) === 'ok');

// 閉じ忘れ・余った」・空の「」・他の括弧は、黙って捨てずに警告する
r = compare('「保存は自動で行われます」と「設定は手動で', SRC);
check('閉じ忘れ警告', r.total === 1 && r.warnings.unclosed === true && r.warnings.unclosedText.startsWith('設定は手動'));
r = compare('A」と「保存は自動で行われます」', SRC);
check('余った」の警告', r.warnings.stray === 1 && r.total === 1);
r = compare('「保存は自動で行われます」と『別』と"設定"と「 」', SRC);
check('他の括弧・空', r.warnings.other === 2 && r.warnings.empty === 1 && r.total === 1, JSON.stringify(r.warnings));
r = compare('「保存は…行われます」', SRC);
check('省略記号', r.warnings.ellipsis === 1 && verdict(r) === 'ng');

// Unicode: 濁点の結合文字(NFD)の原文でも、同じ見た目の引用は一致。濁点を落とした引用は一致にしない
const NFD = 'ひらか\u3099な';
r = compare('「ひらがな」', NFD);
check('NFD原文×NFC下書き=一致', verdict(r) === 'ok');
r = compare('「ひらかな」', NFD);
check('濁点落ちは一致にしない', verdict(r) === 'ng');

// 見えない文字を消してからNFC: 「か+ゼロ幅+結合用の濁点」の原文でも「が」として一致する
r = compare('「ひらがな」', 'ひらか\u200B\u3099な');
check('ゼロ幅をはさんだ濁点=一致', verdict(r) === 'ok');
// 濁点の手前で切れた引用は一致にしない(NFCで原文が「が」になる)
r = compare('「ひらか」', NFD);
check('濁点の手前で切れた引用', verdict(r) === 'ng');
// NFCでも1文字にならない組み合わせ(カ+半濁点)の手前で切れた引用も、一致にしない
r = compare('「鼻濁音はカ」', '鼻濁音はカ\u309Aと書きます。');
check('カ+半濁点の手前で切れた引用', verdict(r) === 'ng');

// 見えない文字は無視
r = compare('「保存は\u200B自動で行われます」', SRC);
check('ゼロ幅スペースは無視', verdict(r) === 'ok');

// サロゲートペア: 印が文字の途中で割れない
r = compare('「𠮷田さんは来ました」', '𠮟田さんは来ました');
const sp = r.quotes[0].near.ops;
check('サロゲートペア', verdict(r) === 'ng' && sp.every((o) => !/[\ud800-\udbff]$|^[\udc00-\udfff]/.test(o.s)), JSON.stringify(sp));
check('サロゲートの印', sp.some((o) => o.t === 'del' && o.s === '𠮷') && sp.some((o) => o.t === 'add' && o.s === '𠮟'));

// 差分の窓: 末尾の本物の差(し→す)が消えない
r = compare('「この機能は、オンとオフを設定から切り替えられまし」', SRC);
const e = r.quotes[0].near.ops;
check('末尾の差を残す', verdict(r) === 'ng' && e.some((o) => o.t === 'del' && o.s === 'し') && e.some((o) => o.t === 'add' && o.s === 'す'), JSON.stringify(e));
// 先頭に余白の文字が差として並ばない(窓の余り)
r = compare('「この機能は、オンとオフを設定で切り替えられます」', '前置きの長い文章です。' + SRC);
const lead = r.quotes[0].near.ops;
check('先頭の余りは差にしない', lead[0].t === 'same' && !lead.some((o) => o.t === 'add' && o.s.length > 2), JSON.stringify(lead));
// 原文にだけある長めの語句が中ほどにある(引用側で削除): 追加として出る
r = compare('「保存は自動で行われます。設定は自動です」', '保存は自動で行われます。ただし例外があります。設定は自動です。');
check('中ほどの削除', verdict(r) === 'ng' && r.quotes[0].near.ops.some((o) => o.t === 'add' && o.s.includes('ただし')), JSON.stringify(r.quotes[0].near));

// 計算量: 閉じない「の洪水と、長い不一致の引用の山でも、数秒で終わる
let t1 = Date.now();
r = compare('「'.repeat(100000), SRC);
check('閉じない「100000個', r.total === 0 && r.warnings.unclosed && Date.now() - t1 < 1000, `${Date.now() - t1}ms`);
t1 = Date.now();
const many = Array.from({ length: 60 }, (_, i) => `「${'ぬ'.repeat(40)}${i}ね」`).join('');
r = compare(many, 'あ'.repeat(200000) + SRC);
check('不一致60件×20万字', r.total === 60 && Date.now() - t1 < 6000, `${Date.now() - t1}ms`);
check('上限超えは「探さない」', r.quotes.some((q) => q.near && q.near.skipped) || r.quotes.every((q) => q.near === null), 'near:' + r.quotes.filter((q) => q.near && q.near.skipped).length);

console.log(`${passed}件OK / ${failed}件NG`);
process.exit(failed ? 1 : 0);
