/* para-reader · 前端主逻辑（桌面端与手机端共用） */
(() => {
'use strict';

window.addEventListener('error', e => {
  const box = document.getElementById('toast');
  if (box) { box.textContent = '脚本错误：' + (e.message || '') + ' @' + (e.lineno || '?'); box.classList.add('on'); }
  document.title = 'ERR ' + (e.message || '') + ' @' + (e.lineno || '?');
  try { clog('JS错误: ' + (e.message || '') + ' @' + (e.lineno || '?')); } catch (x) {}
});

/* ---------------- 基础工具 ---------------- */
const BUILD_VER = 'v16 · 2025-10-20';
try {
  const _bt0 = document.getElementById('buildTag');
  if (_bt0) _bt0.textContent = BUILD_VER;
  document.title = 'para-reader · 双语平行阅读器 ' + BUILD_VER.split(' ·')[0];
} catch (e) {}
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

const store = {
  get settings() {
    return LS.get('c4.settings', {
      freeTrans: true, freeDict: true, llm: false,
      llmBase: 'https://api.deepseek.com', llmKey: '', llmModel: 'deepseek-chat',
      fs: 18, mode: 'both', layout: 'stack',
    });
  },
  set settings(v) { LS.set('c4.settings', v); },
  get vocab() { return LS.get('c4.vocab', []); },
  set vocab(v) { LS.set('c4.vocab', v); },
  get trans() { return LS.get('c4.trans', {}); },
  set trans(v) { LS.set('c4.trans', capCache(v || {}, 3000)); },
  get mine() { return LS.get('c4.mine', []); },
  set mine(v) { LS.set('c4.mine', v); },
  get answers() { return LS.get('c4.answers', {}); },
  set answers(v) { LS.set('c4.answers', v); },
  get last() { return LS.get('c4.last', null); },
  set last(v) { LS.set('c4.last', v); },
};
let SET = store.settings;

/* ---------------- 词典 ---------------- */
const DICT = new Map((window.CET4_DICT || []).map(r => [r[0], r]));
const LEMMA = window.CET4_LEMMA || {};
const LV_TEXT = {
  other: '常用', cet4: '高频', cet6: '进阶', ky: '进阶', gk: '基础', zk: '基础' };

function lookupOne(w) {
  const cands = [w];
  if (LEMMA[w]) cands.push(LEMMA[w]);
  for (const suf of ['ies', 'ied', 'ing', 'ing', 'ed', 'es', 's', 'er', 'est', 'ly', 'n']) {
    if (w.endsWith(suf) && w.length > suf.length + 2) {
      const base = w.slice(0, -suf.length);
      cands.push(base, base + 'e', base + 'y');
      if (base.length > 2 && base[base.length - 1] === base[base.length - 2]) cands.push(base.slice(0, -1));
    }
  }
  for (const c of cands) {
    const r = DICT.get(c);
    if (r) return { w: c, ph: r[1] || '', pos: r[2] || '', cn: r[3] || '', lv: r[4] || '', hi: !!r[5] };
  }
  return null;
}

function lookupLocal(raw) {
  const w = String(raw || '').toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/g, '');
  if (!w) return null;
  // 复合词（problem-solving / two-thirds / upper-year）：先整词查，查不到拆开逐段查
  if (w.includes('-') || w.includes("'")) {
    const hit0 = lookupOne(w);
    if (!hit0) {
      const segs = w.split(/[-']/).filter(x => x.length > 1);
      const parts = [];
      for (const sg of segs) {
        const r = lookupOne(sg);
        if (r) parts.push(r);
      }
      if (parts.length) {
        return {
          word: w, form: w, phonetic: parts[0].ph || '', pos: parts.map(p => p.pos).filter(Boolean).join(' + '),
          cn: parts.map(p => `${p.w} ${p.cn}`).join('；'), level: parts[0].lv || '',
          high: parts.some(p => p.hi), changed: false, src: 'local', compound: true,
          parts: parts.map(p => ({ w: p.w, cn: p.cn, pos: p.pos })),
        };
      }
    }
  }
  const hit = lookupOne(w);
  if (hit) {
    return { word: hit.w, form: w, phonetic: hit.ph, pos: hit.pos, cn: hit.cn,
      level: hit.lv, high: hit.hi, changed: hit.w !== w, src: 'local' };
  }
  return { word: w, form: w, phonetic: '', pos: '', cn: '', level: '', high: false, changed: false, missing: true };
}

/* ---------------- 免费公共接口 ---------------- */
/* 桌面端经本地代理请求（避开 CORS）；手机 WebView 直连 */
function xfetch(url, signal) {
  const viaProxy = location.protocol.startsWith('http') && /^https?:\/\//.test(url)
    && !url.startsWith(location.origin);
  return fetch(viaProxy ? '/api/proxy?u=' + encodeURIComponent(url) : url,
    signal ? { signal } : undefined);
}

const API = {
  async youdaoTrans(text, signal) {
    // 有道翻译公开接口（国内直连最稳），一次最多 2000 字符
    if (!youdaoReady()) throw new Error('有道冷却中，先走谷歌');
    await youdaoGate();
    const u = 'https://aidemo.youdao.com/trans?q=' + encodeURIComponent(text.slice(0, 1800))
      + '&from=en&to=zh-CHS';
    const r = await xfetch(u, signal);
    if (!r.ok) throw new Error('有道 HTTP ' + r.status);
    const j = await r.json();
    if (j && j.errorCode && String(j.errorCode) !== '0') {
      const code = String(j.errorCode);
      if (code === '411' || code === '108') {          // 411=限流 108=拉黑
        _youdaoCoolUntil = Date.now() + YD_COOL;
        _youdaoFail += 1;
        throw new Error('有道限流(' + code + ')，改用谷歌');
      }
      throw new Error('有道错误码 ' + code);
    }
    _youdaoFail = 0;
    const t = j && j.translation;
    if (Array.isArray(t) && t.length) return t.join('').trim();
    if (typeof t === 'string' && t.trim()) return t.trim();
    throw new Error('有道无译文');
  },
  async gtranslate(text, signal) {
    // 谷歌三个公共端点轮着试（国内哪条通就用哪条）
    const q = encodeURIComponent(text);
    const urls = [
      'https://translate.google.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=' + q,
      'https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=zh-CN&q=' + q,
      'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=' + q,
    ];
    let last = null;
    for (const url of urls) {
      try {
        let r;
        try { r = await fetch(url, signal ? { signal } : undefined); }
        catch (e) { r = await xfetch(url, signal); }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        let out = '';
        if (Array.isArray(j) && Array.isArray(j[0]) && Array.isArray(j[0][0])) {
          out = j[0].map(x => x[0] || '').join('');
        } else if (Array.isArray(j) && typeof j[0] === 'string') {
          out = j.join('');
        }
        if (out && out.trim()) return out.trim();
        throw new Error('空译文');
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        last = e;
      }
    }
    throw last || new Error('谷歌接口都不通');
  },
  async mymemory(text, signal) {
    const u = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text.slice(0, 500))
      + '&langpair=en|zh-CN';
    const r = await xfetch(u, signal);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const t = j && j.responseData && j.responseData.translatedText;
    if (t && t.trim() && !/MYMEMORY WARNING/i.test(t)) return t.trim();
    throw new Error('MyMemory 无译文');
  },
  async iciba(word, signal) {    const r = await xfetch('https://dict-mobile.iciba.com/interface/index.php?c=word&m=getsuggest&nums=1&is_need_mean=1&word='
      + encodeURIComponent(word), signal);
    if (!r.ok) return null;
    const j = await r.json();
    const m = j && j.message && j.message[0];
    return m ? { cn: m.paraphrase || '', word: m.key || '' } : null;
  },
};

/* ---------------- 加载遮罩 / 提示 ---------------- */
const ov = { box: $('#ov'), msg: $('#ovMsg'), ctl: null };
function busy(on, msg = '处理中…') {
  ov.box.classList.toggle('on', on);
  if (msg) ov.msg.textContent = msg;
  if (!on) { ov.ctl = null; }
  return ov.ctl;
}
function newCtl() { ov.ctl = new AbortController(); return ov.ctl; }
$('#ovCancel').onclick = () => { if (ov.ctl) ov.ctl.abort(); busy(false); toast('已取消'); };

let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

/* ---------------- 视图切换 ---------------- */
let view = 'lib';
/* 把关键状态写到本机日志（%TEMP%\c4reader_client.log） */
function clog(msg) {
  try {
    if (!SERVER) return;
    fetch('/api/log?msg=' + encodeURIComponent(String(msg).slice(0, 600)), { cache: 'no-store' }).catch(() => {});
  } catch (e) {}
}

function go(v) {
  view = v;
  for (const name of ['lib', 'read', 'import', 'vocab', 'set']) {
    $('#v-' + name).style.display = name === v ? '' : 'none';
  }
  $$('#rail button,#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}
$$('#rail button,#tabbar button').forEach(b => { b.onclick = () => go(b.dataset.view); });

/* ---------------- 题库 ---------------- */
const PAPERS = (window.CET4_DATA && window.CET4_DATA.papers) || [];
const KIND_TAG = { cloze: '选词', long: '长篇', careful: '仔细' };

function initLibrary() {
  const years = [...new Set(PAPERS.map(p => p.year))].sort((a, b) => b - a);
  $('#selYear').innerHTML = years.map(y => `<option value="${y}">${y} 年</option>`).join('');
  $('#selYear').onchange = () => { syncMonths(); renderLibrary(); };
  $('#selMonth').onchange = () => { syncSets(); renderLibrary(); };
  $('#selSet').onchange = renderLibrary;
  syncMonths();
}

function pickPaper() {
  const y = $('#selYear').value, m = $('#selMonth').value, s = $('#selSet').value;
  return PAPERS.find(p => String(p.year) === y && String(p.month) === m && `第${p.set}套` === s)
    || PAPERS.find(p => String(p.year) === y) || PAPERS[0];
}

function syncMonths() {
  const y = $('#selYear').value;
  const list = PAPERS.filter(p => String(p.year) === y);
  const months = [...new Set(list.map(p => p.month))].sort((a, b) => a - b);
  $('#selMonth').innerHTML = months.map(v => `<option value="${v}">${v} 月</option>`).join('');
  syncSets();
}

function syncSets() {
  const y = $('#selYear').value, m = $('#selMonth').value;
  const list = PAPERS.filter(p => String(p.year) === y && String(p.month) === m);
  $('#selSet').innerHTML = list.map(p => `<option value="第${p.set}套">第${p.set}套</option>`).join('');
}

function renderLibrary() {
  const p = pickPaper();
  if (!p) return;
  const box = $('#artList');
  box.innerHTML = '';
  p.sections.forEach((s, i) => {
    const el = document.createElement('div');
    el.className = 'art';
    el.dataset.kind = s.kind;
    const sub = s.kind === 'cloze'
      ? `${(s.blanks || []).length} 个空 · ${Object.keys(s.bank || {}).length} 词词库 · ${s.text.length} 字符`
      : s.kind === 'long'
        ? `${(s.text.length / 1) | 0} 字符 · ${(s.statements || []).length} 道匹配题`
        : `${s.sentences.length} 句 · ${s.text.length} 字符`;
    el.innerHTML = `<div class="tag">${KIND_TAG[s.kind] || 'P'}</div>
      <div class="meta"><div class="name">${s.name}</div><div class="sub">${sub}</div></div>
      <div class="go">›</div>`;
    el.onclick = () => openSection(p, i);
    box.appendChild(el);
  });
  const dup = p.dupOf ? ` · <span class="pill">阅读与 ${p.dupOf} 相同</span>` : '';
  $('#libInfo').innerHTML = `${p.label} · 共 ${p.sections.length} 篇${dup}`;
  renderMine();
}

function renderMine() {
  const mine = store.mine;
  const card = $('#myImportCard');
  card.style.display = mine.length ? '' : 'none';
  if (!mine.length) return;
  const box = $('#myList');
  box.innerHTML = '';
  mine.forEach((m, i) => {
    const el = document.createElement('div');
    el.className = 'art';
    el.dataset.kind = 'careful';
    el.innerHTML = `<div class="tag">自</div>
      <div class="meta"><div class="name">${m.title || '导入文章 ' + (i + 1)}</div>
      <div class="sub">${m.text.length} 字符 · ${new Date(m.at).toLocaleDateString()}</div></div>
      <div class="go">›</div>`;
    el.onclick = () => openMine(i);
    box.appendChild(el);
  });
}

/* ---------------- 阅读 ---------------- */
let cur = null;   // {title, sub, section, sentences, kind}

function splitSentences(text) {
  const ABBR = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'jr', 'sr', 'vs', 'etc', 'u.s', 'u.k', 'a.m', 'p.m', 'no', 'inc', 'ltd', 'co', 'ph.d', 'phd', 'b.a', 'm.a', 'b.sc', 'm.sc', 'vol', 'pp', 'ch', 'sec', 'al', 'dept', 'univ', 'gov', 'corp', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec']);
  const out = [];
  let buf = '';
  const t = String(text).replace(/\s+/g, ' ').trim();
  for (let i = 0; i < t.length; i++) {
    buf += t[i];
    if (!'.?!'.includes(t[i])) continue;
    let j = i + 1;
    while (j < t.length && '"\'”’)'.includes(t[j])) { buf += t[j]; j++; }
    const words = buf.trim().split(/\s+/);
    const last = (words[words.length - 1] || '').replace(/[.,;:!?"')\]]+$/, '').toLowerCase();
    if (t[i] === '.' && (ABBR.has(last) || /^[a-z]$/.test(last))) { i = j - 1; continue; }
    if (/^\[\d+\]$/.test(last)) { i = j - 1; continue; }
    if (j < t.length && t[j] === ' ') { out.push(buf.trim()); buf = ''; i = j; continue; }
  }
  if (buf.trim()) out.push(buf.trim());
  return out.filter(s => s.replace(/\[\d+\]/g, '').length > 1);
}

function openSection(p, idx) {
  const s = p.sections[idx];
  cur = {
    key: s.id,
    title: s.name,
    sub: `${p.label}${s.title ? ' · ' + s.title : ''}`,
    section: s,
    kind: s.kind,
    sentences: s.sentences && s.sentences.length ? s.sentences : splitSentences(s.text),
  };
  store.last = { type: 'paper', label: p.label, idx };
  // 预制答案：选词填空打开就把内置答案填进去，不用点按钮
  if (s.kind === 'cloze' && !(store.answers[s.id] && Object.keys(store.answers[s.id]).length)) {
    const built = lookupAnswers(`${p.label}`, s.name);
    if (built) {
      const bank = s.bank || {};
      const filled = {};
      for (let k = 26; k <= 35; k++) {
        const letter = built[k] || built[String(k)];
        if (letter && bank[letter]) filled[k] = bank[letter];
      }
      if (Object.keys(filled).length) {
        const all = store.answers;
        all[s.id] = filled;
        store.answers = all;
      }
    }
  }
  renderReader();
  go('read');
}

function openMine(i) {
  const m = store.mine[i];
  cur = { key: 'mine-' + m.at, title: m.title || '导入文章', sub: '我的导入', section: null, kind: 'careful', sentences: splitSentences(m.text) };
  store.last = { type: 'mine', at: m.at };
  renderReader();
  go('read');
}

function capCache(obj, limit) {
  const ks = Object.keys(obj);
  if (ks.length <= limit) return obj;
  ks.slice(0, ks.length - limit).forEach(k => { delete obj[k]; });
  return obj;
}

function esc(s) { return s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

function wordify(sentence, answers) {
  // [26] → blank chip；其余按词切，词包 <w>
  const parts = sentence.split(/(\[\d+\])/g);
  return parts.map(seg => {
    const m = seg.match(/^\[(\d+)\]$/);
    if (m) {
      const no = m[1];
      const filled = answers && answers[no];
      return `<span class="blank ${filled ? 'filled' : ''}" data-no="${no}">${filled ? esc(filled) : no}</span>`;
    }
    return esc(seg).replace(/[A-Za-z][A-Za-z'’-]*/g, w => `<w>${w}</w>`);
  }).join('');
}

function renderReader() {
  const box = $('#reader');
  if (!cur) return;
  const tr = store.trans;
  const answers = cur.section && cur.section.kind === 'cloze' ? (store.answers[cur.key] || {}) : {};
  const head = `<div class="head"><h2>${esc(cur.title)}</h2><div class="sub">${esc(cur.sub)} · ${cur.sentences.length} 句</div></div>`;
  const body = cur.sentences.map((s, i) => {
    const zh = tr[cur.key + ':' + i] || '';
    return `<div class="sen" data-i="${i}">
      <div class="en">${wordify(s, answers)}</div>
      <div class="zh ${zh ? '' : 'placeholder'}">${zh ? esc(zh) : '（未翻译）'}</div>
    </div>`;
  }).join('');
  // 长篇阅读：把 36–45 十道匹配题也列出来，方便对着段落找答案
  const stmts = (cur.section && cur.section.kind === 'long' && (cur.section.statements || []).length)
    ? `<div class="card" style="margin-top:18px"><h3>匹配题（36–45）：点句号前的字母直接在段落里定位</h3>
        <div class="stmts">${cur.section.statements.map(s =>
          `<div class="stmt" data-no="${s.no}"><b>${s.no}.</b> ${esc(s.text)}</div>`).join('')}</div></div>`
    : '';

  const bank = (cur.section && cur.section.kind === 'cloze')    ? `<div class="card" style="margin-top:18px"><h3>词库：点词填入当前空</h3>
        <div class="bank">${Object.entries(cur.section.bank || {}).map(([k, w]) =>
          `<button class="wchip ${Object.values(answers).includes(w) ? 'used' : ''}" data-word="${esc(w)}">${k}) ${esc(w)}</button>`).join('')}</div>
        <div class="row" style="margin-top:14px">
          <button class="btn sm" id="autoFill">联网匹配标准答案</button>
          <button class="btn sm ghost" id="manualFill">手动填答案</button>
          <button class="btn sm ghost" id="clearFill">清空</button>
        </div></div>`
    : '';
  box.innerHTML = head + body + stmts + bank;

  const rf = $('#reader');
  rf.classList.toggle('enOnly', SET.mode === 'en');
  rf.classList.toggle('columns', SET.layout === 'col');
  document.documentElement.style.setProperty('--fs', SET.fs + 'px');
  document.documentElement.style.setProperty('--zh', Math.round(SET.fs * 0.84) + 'px');

  let activeBlank = null;
  box.addEventListener('click', e => {
    const b = e.target.closest('.blank');
    if (b) {
      activeBlank = b.dataset.no;
      $$('.blank', box).forEach(x => x.classList.toggle('active', x === b));
      toast('已选中第 ' + activeBlank + ' 空，点下面的词库填入', 1800);
      return;
    }
    const wc = e.target.closest('.wchip');
    if (wc) { fillBlank(activeBlank, wc.dataset.word); return; }
  }, { once: false });

  const bind = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
  bind('autoFill', autoFillAnswers);
  bind('manualFill', manualFill);
  bind('clearFill', () => { const a = store.answers; delete a[cur.key]; store.answers = a; renderReader(); });

  $$('#reader w').forEach(w => {
    w.onclick = ev => { ev.stopPropagation(); showWordCard(w.textContent, w); };
  });
}

function fillBlank(no, word) {
  if (!no) { toast('先点正文里的空号，再点词库里的词'); return; }
  const all = store.answers;
  const a = all[cur.key] || {};
  a[no] = word;
  all[cur.key] = a;
  store.answers = all;
  renderReader();
}

function manualFill() {
  const a = store.answers[cur.key] || {};
  const hint = (cur.section.blanks || []).map(n => n + '.').join(' ');
  const txt = prompt('按「26.单词 27.单词 …」填写（空格分隔即可）：\n空位：' + hint, Object.entries(a).map(([k, v]) => k + '.' + v).join(' '));
  if (txt == null) return;
  const next = {};
  const bank = cur.section.bank || {};
  for (const m of txt.matchAll(/(\d{2})\s*[.、:．]?\s*([A-Oa-o])\b/g)) {
    const letter = m[2].toUpperCase();
    if (bank[letter]) next[m[1]] = bank[letter];
  }
  for (const m of txt.matchAll(/(\d{2})\s*[.、:．]\s*([A-Za-z][A-Za-z'-]+)/g)) {
    if (!next[m[1]]) next[m[1]] = m[2];
  }
  if (!Object.keys(next).length) { toast('没解析出答案，试试「26.crawling 27.hunt」这种格式'); return; }
  const all = store.answers;
  all[cur.key] = next;
  store.answers = all;
  renderReader();
  toast('已填入 ' + Object.keys(next).length + ' 个空');
}

/* 标准答案：优先用内置题库（零 token），没有就让用户粘贴公开答案 */
const BANK_ANS = (window.CET4_ANSWERS || {});

function parseAnswerText(txt) {
  const out = {};
  for (const m of txt.matchAll(/(2[6-9]|30)\s*[-–—~至]\s*(2[6-9]|3[0-5])\s*[:：]?\s*([A-O]{4,6})/g)) {
    const a = +m[1], b = +m[2], ls = m[3];
    if (b - a + 1 === ls.length) for (let i = 0; i < ls.length; i++) out[a + i] = ls[i];
  }
  for (const m of txt.matchAll(/\b(2[6-9]|3[0-5])\s*[.、:：)）]?\s*([A-O])(?![A-Za-z])/g)) {
    if (!out[+m[1]]) out[+m[1]] = m[2];
  }
  let n = 0;
  for (let k = 26; k <= 35; k++) if (out[k]) n++;
  return n === 10 ? out : null;
}

function applyAnswers(map) {
  const sec = cur.section;
  const bank = sec.bank || {};
  const filled = {};
  for (let k = 26; k <= 35; k++) {
    const letter = map[k] || map[String(k)];
    if (!letter) continue;
    const word = bank[letter];
    if (word) filled[k] = word;
  }
  if (!Object.keys(filled).length) { toast('答案字母在词库里对不上，请检查'); return false; }
  const all = store.answers;
  all[cur.key] = filled;
  store.answers = all;
  renderReader();
  return true;
}


/* 按「年 月 第N套」查内置答案，容忍空格/中文数字差异 */
function lookupAnswers(label) {
  if (!label) return null;
  const key = String(label).replace(/ ·.*/, '').trim();
  let hit = BANK_ANS[key];
  if (hit) return hit;
  const m = key.match(/(\d{4})\s*年\s*(\d{1,2})\s*月.*?第\s*([1-3一二三])\s*套/);
  if (m) {
    const zh = { '一': '1', '二': '2', '三': '3' }[m[3]] || m[3];
    hit = BANK_ANS[`${m[1]}年${+m[2]}月 第${zh}套`];
  }
  return hit || null;
}

async function autoFillAnswers() {
  const sec = cur.section;
  if (!sec || sec.kind !== 'cloze') return;
  const label = (cur.sub || '').replace(/ ·.*/, '');
  const built = lookupAnswers(cur.sub);
  if (built) {
    if (applyAnswers(built)) toast('已填入内置标准答案（离线，零消耗）');
    return;
  }
  toast(`这套（${label}）没有内置答案，请粘贴：内置共 ${Object.keys(BANK_ANS).length} 套`, 4200);
  const txt = prompt(`「${label}」没有内置答案。\n把网上搜到的答案粘贴进来，例如：\n26-30 NIFEH 31-35 ALKJC\n或 26.N 27.I 28.F …`, '');
  if (!txt) return;
  const map = parseAnswerText(txt);
  if (!map) { toast('没解析出 26–35 这 10 个答案，检查一下格式', 3600); return; }
  if (applyAnswers(map)) toast('已按你粘贴的答案填入');
}

function openManualAfterFail() { setTimeout(manualFill, 2200); }

/* ---------------- 单词卡 ---------------- */
let cardWord = null;
function showWordCard(raw, anchorEl) {
  const word = String(raw).toLowerCase().replace(/^[^a-z]+|[^a-z'-]+$/g, '');
  if (!word) return;
  const info = lookupLocal(word);
  cardWord = info;
  paintCard(info);
  $('#mask').classList.add('on');
  $('#sheet').classList.add('on');
  if (anchorEl) { $$('#reader w').forEach(w => w.classList.toggle('sel', w === anchorEl)); }
}

function paintCard(info) {
  $('#swWord').textContent = info.word + (info.changed ? `（${info.form}）` : '');
  $('#swPh').textContent = info.phonetic ? '美 ' + info.phonetic : '';
  const badge = [];
  if (info.high) badge.push('<span class="pill hi">高频</span>');
  else if (info.level && LV_TEXT[info.level]) badge.push(`<span class="pill">${LV_TEXT[info.level]}</span>`);
  if (info.src === 'net') badge.push('<span class="pill">联网</span>');
  $('#swBadge').innerHTML = badge.join(' ');
  let body = '';
  if (info.compound && info.parts && info.parts.length) {
    body = info.parts.map(p => `<div class="part"><b>${esc(p.w)}</b>`
      + (p.pos ? ` <span class="pos">${esc(p.pos)}</span>` : '')
      + (p.cn ? ` ${esc(p.cn)}` : '') + '</div>').join('');
  } else if (info.cn) {
    body = esc(info.cn).replace(/\n/g, '<br>').replace(/^([a-z]+\.)/i, '<span class="pos">$1</span>');
  } else if (info.pos) {
    body = `<span class="pos">${esc(info.pos)}</span>`;
  }
  if (info.defs && info.defs.length) body += (body ? '<br>' : '') + info.defs.map(d => esc(d)).join('<br>');
  if (!body) body = '<span style="color:var(--txt-3)">本地词库没有这个词，点「联网查词」试试</span>';
  $('#swBody').innerHTML = body;
  const inVocab = store.vocab.some(v => v.word === info.word);
  $('#swAdd').textContent = inVocab ? '已在生词本' : '加入生词本';
  $('#swAdd').disabled = inVocab;
}

$('#sheetClose').onclick = closeCard;
$('#mask').onclick = closeCard;
function closeCard() {
  $('#mask').classList.remove('on');
  $('#sheet').classList.remove('on');
  $$('#reader w.sel').forEach(w => w.classList.remove('sel'));
}

function sentenceOf(el) {
  if (!el) return '';
  let n = el;
  while (n && !(n.classList && n.classList.contains('sen'))) n = n.parentElement;
  const en = n && n.querySelector('.en');
  return en ? en.textContent.trim().slice(0, 400) : '';
}

$('#swAdd').onclick = () => {
  if (!cardWord) return;
  const list = store.vocab;
  if (list.some(v => v.word === cardWord.word)) return;
  const ctx = sentenceOf(document.querySelector('#reader w.sel')) || (cur ? (cur.sentences[0] || '') : '');
  list.push({ word: cardWord.word, ph: cardWord.phonetic, pos: cardWord.pos, cn: cardWord.cn,
              high: cardWord.high, ctx: ctx.slice(0, 400), art: cur ? cur.title : '', at: Date.now() });
  store.vocab = list;
  paintCard(cardWord);
  toast('已加入生词本');
  renderVocab();
};

$('#swNet').onclick = async () => {
  if (!cardWord) return;
  busy(true, '正在联网查词…');
  const ctl = newCtl();
  try {
    const w = cardWord.form || cardWord.word;
    const info = { ...cardWord, src: 'net' };
    const y = await API.youdao(w, ctl.signal).catch(() => null);
    if (y && y.cn) info.cn = y.cn;
    if (!info.cn) {
      const ic = await API.iciba(w, ctl.signal).catch(() => null);
      if (ic && ic.cn) info.cn = ic.cn.replace(/,/g, '；');
    }
    if (!info.phonetic || !info.pos || !info.cn) {
      const yd = await API.youdaoDetail(w, ctl.signal).catch(() => null);
      if (yd) {
        if (yd.phonetic && !info.phonetic) info.phonetic = yd.phonetic;
        if (yd.cn && !info.cn) info.cn = yd.cn;
        if (yd.cet4) info.cet4High = true;
      }
    }
    if (!info.phonetic || !info.pos || !info.cn) {
      const d = await API.dictApi(w, ctl.signal).catch(() => null);
      if (d) {
        if (d.phonetic) info.phonetic = d.phonetic;
        if (d.pos && !info.pos) info.pos = d.pos;
        if (d.defs && d.defs.length) info.defs = d.defs;
      }
    }
    busy(false);
    if (!info.cn && !info.pos && !info.defs) { toast('联网也没查到这个词，可能拼写有误'); return; }
    cardWord = info;
    paintCard(info);
  } catch (e) {
    busy(false);
    if (e.name !== 'AbortError') toast('查词失败：' + e.message);
  }
};

/* ---------------- 阅读工具栏 ---------------- */
$('#modeBtn').onclick = () => {
  SET.mode = SET.mode === 'both' ? 'en' : 'both';
  SET = SET; store.settings = SET;
  $('#modeBtn').textContent = SET.mode === 'both' ? '中英对照' : '纯英文';
  $('#modeBtn').classList.toggle('on', SET.mode === 'both');
  $('#reader').classList.toggle('enOnly', SET.mode === 'en');
};
$('#layoutBtn').onclick = () => {
  SET.layout = SET.layout === 'stack' ? 'col' : 'stack';
  store.settings = SET;
  $('#layoutBtn').classList.toggle('on', SET.layout === 'col');
  $('#reader').classList.toggle('columns', SET.layout === 'col');
};
const setFont = d => {
  SET.fs = Math.min(30, Math.max(14, SET.fs + d));
  store.settings = SET;
  document.documentElement.style.setProperty('--fs', SET.fs + 'px');
  document.documentElement.style.setProperty('--zh', Math.round(SET.fs * 0.84) + 'px');
};
$('#fontUp').onclick = () => setFont(1);
$('#fontDown').onclick = () => setFont(-1);
$('#setFontUp').onclick = () => setFont(1);
$('#setFontDown').onclick = () => setFont(-1);

/* ---------------- 逐句翻译（免费优先） ---------------- */

/* 单句翻译：免费链路（Google → 有道）→ 可选大模型兜底；带退避重试 */
let _youdaoLast = 0;
let _youdaoChain = Promise.resolve();
let _youdaoCoolUntil = 0;   // 触发限流后的冷却截止时间
let _youdaoFail = 0;        // 连续失败次数
const YD_GAP = 950;         // 有道演示接口限流很紧，相邻两次至少隔 950ms
const YD_COOL = 120000;     // 撞到 411/108 先歇两分钟

function youdaoReady() {
  return Date.now() >= _youdaoCoolUntil;
}

function youdaoGate() {
  _youdaoChain = _youdaoChain.then(async () => {
    const wait = YD_GAP - (Date.now() - _youdaoLast);
    if (wait > 0) await sleep(wait);
    _youdaoLast = Date.now();
  });
  return _youdaoChain;
}

async function translateOne(text, signal) {
  const chain = [];
  if (SET.freeTrans !== false) {
    if (youdaoReady()) chain.push(() => API.youdaoTrans(text, signal));  // 有道优先（零 token）
    chain.push(() => API.gtranslate(text, signal));    // 谷歌三主机备用
    chain.push(() => API.mymemory(text, signal));      // 最后兜底
  }
  let last = null;
  for (let k = 0; k < chain.length; k++) {
    if (signal && signal.aborted) throw new Error('cancelled');
    try {
      const zh = await chain[k]();
      if (zh && zh.trim()) return zh.trim();
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      last = e;
      await sleep(300 * (k + 1));
    }
  }
  if (SET.llm) {
    const out = await llmChat([
      { role: 'system', content: '把下面这句英文翻成通顺的中文，只给译文，不要解释。' },
      { role: 'user', content: text },
    ], { temp: 0.2 });
    if (out && out.trim()) return out.trim();
  }
  throw last || new Error('翻译失败');
}

/* 有道支持一次翻多句：用换行分隔，译文也按换行返回，条数对得上就能一句对一句 */
async function youdaoBatch(texts, signal) {
  const joined = texts.join('\n');
  if (!joined.trim() || joined.length > 1800) return null;
  if (!youdaoReady()) throw new Error('有道冷却中');
  await youdaoGate();
  const u = 'https://aidemo.youdao.com/trans?q=' + encodeURIComponent(joined) + '&from=en&to=zh-CHS';
  const r = await xfetch(u, signal);
  if (!r.ok) throw new Error('有道 HTTP ' + r.status);
  const j = await r.json();
  const code = String((j && j.errorCode) || '0');
  if (code === '411' || code === '108') {
    _youdaoCoolUntil = Date.now() + YD_COOL;
    throw new Error('有道限流(' + code + ')');
  }
  if (code !== '0') throw new Error('有道错误码 ' + code);
  const t = Array.isArray(j.translation) ? j.translation.join('') : (j.translation || '');
  const parts = String(t).split('\n').map(x => x.trim()).filter(Boolean);
  if (parts.length !== texts.length) return null;   // 对齐数量不对就放弃这批
  return parts;
}

/* 把待译句子切成小批：一次最多 9 句 / 1300 字符 */
function makeBatches(items) {
  const out = [];
  let cur = [], size = 0;
  for (const it of items) {
    const len = it.t.length;
    if (cur.length && (size + len > 1300 || cur.length >= 9)) { out.push(cur); cur = []; size = 0; }
    cur.push(it); size += len + 1;
  }
  if (cur.length) out.push(cur);
  return out;
}

async function transAll(sh, tr, ctl) {
  const todo = [];
  sh.sentences.forEach((t, i) => { if (!tr[sh.key + ':' + i]) todo.push({ i, t }); });
  if (!todo.length) return { done: 0, fail: 0 };
  let done = 0, fail = 0;

  if (SERVER) {
    // 电脑端：走后端批量接口（带磁盘缓存，重复句子不再请求）
    const batches = [];
    for (let k = 0; k < todo.length; k += 12) batches.push(todo.slice(k, k + 12));
    ov.msg.textContent = `正在翻译 0 / ${todo.length} 句…`;
    for (const b of batches) {
      if (ctl.signal.aborted) break;
      try {
        const res = await fetch('/api/trans', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ texts: b.map(x => x.t) }), signal: ctl.signal,
        });
        const j = await res.json();
        if (j && Array.isArray(j.zh)) {
          j.zh.forEach((zh, k) => {
            if (zh) { tr[sh.key + ':' + b[k].i] = zh; done++; }
            else fail++;
          });
        } else { fail += b.length; }
      } catch (e) {
        if (e.name === 'AbortError') break;
        fail += b.length;
        (window.__transErrs = window.__transErrs || []).push('后端 ' + e.message);
      }
      ov.msg.textContent = `正在翻译 ${done} / ${todo.length} 句…`;
    }
    if (fail && SET.llm && SET.llmKey) {
      const left = [];
      sh.sentences.forEach((t, i) => { if (!tr[sh.key + ':' + i]) left.push({ i, t }); });
      for (let k = 0; k < left.length; k += 10) {
        const b = left.slice(k, k + 10);
        try {
          const zh = await llmTranslateBatch(b.map(x => x.t));
          if (zh) {
            zh.forEach((z, n) => { if (z) { tr[sh.key + ':' + b[n].i] = z; done++; fail--; } });
            ov.msg.textContent = `正在用大模型补译 ${done} / ${todo.length} 句…`;
          }
        } catch (e) { break; }
      }
    }
    return { done, fail };
  }

  // 手机端（无后端）：直接批量打有道，失败再退回逐句
  const batches = makeBatches(todo);
  for (const b of batches) {
    if (ctl.signal.aborted) break;
    let got = null;
    try { got = await youdaoBatch(b.map(x => x.t), ctl.signal); } catch (e) { got = null; }
    if (got) {
      got.forEach((zh, k) => { tr[sh.key + ':' + b[k].i] = zh; done++; });
    } else {
      for (const it of b) {
        if (ctl.signal.aborted) break;
        try {
          const zh = await translateOne(it.t, ctl.signal);
          tr[sh.key + ':' + it.i] = zh; done++;
        } catch (e) {
          if (e.name === 'AbortError' || e.message === 'cancelled') break;
          fail++;
        }
      }
    }
    ov.msg.textContent = `正在翻译 ${done} / ${todo.length} 句…`;
  }
  if (fail && SET.llm && SET.llmKey) {
    const left = [];
    sh.sentences.forEach((t, i) => { if (!tr[sh.key + ':' + i]) left.push({ i, t }); });
    for (let k = 0; k < left.length; k += 10) {
      const b = left.slice(k, k + 10);
      try {
        const zh = await llmTranslateBatch(b.map(x => x.t));
        if (zh) {
          zh.forEach((z, n) => { if (z) { tr[sh.key + ':' + b[n].i] = z; done++; fail--; } });
        }
      } catch (e) { break; }
    }
  }
  return { done, fail };
}

$('#transBtn').onclick = async () => {
  if (!cur) { toast('先打开一篇文章'); return; }
  const tr = store.trans;
  window.__transErrs = [];
  busy(true, '正在翻译…');
  const ctl = newCtl();
  try {
    const { done, fail } = await transAll(cur, tr, ctl);
    store.trans = tr;
    busy(false);
    if (!youdaoReady() && done) toast('有道被限流，本次已自动改用谷歌翻译', 3500);
    if (done) { renderReader(); toast(`已翻译 ${done} 句${fail ? `，${fail} 句失败（可再点一次补译）` : ''}`); }
    else {
      const why = (window.__transErrs && window.__transErrs.length)
        ? '（' + window.__transErrs.slice(-3).join(' / ') + '）' : '';
      toast('翻译失败' + why + '。可在设置里开大模型兜底，或稍后重试', 5200);
    }
  } catch (e) {
    busy(false);
    if (e.name !== 'AbortError') toast('翻译出错：' + e.message);
  }
};

/* ---------------- 校验原文 ---------------- */
function estimateTokens(text) {
  // 粗估：英文约 4 字符/token，中文约 1 字/token
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return Math.round(cjk + (text.length - cjk) / 3.8);
}

$('#verifyBtn').onclick = async () => {
  if (!cur) { toast('先打开一篇文章'); return; }
  const text = cur.sentences.join(' ');
  // 只有会联网（走大模型）时才需要预估；本机题库比对不消耗额度
  const willUseLLM = !SERVER && SET.llm;
  if (willUseLLM) {
    const est = estimateTokens(text);
    const ok = confirm(`本次校验要把约 ${text.length} 字符（≈${est} tokens）发给大模型。\n\n继续吗？`);
    if (!ok) { toast('已取消'); return; }
  }
  busy(true, '正在比对参考原文…');
  try {
    let report = null;
    if (SERVER) {
      report = await apiPost('/api/verify', { text, key: cur.key });
    }
    if (report && report.found) {
      busy(false);
      renderReport(report);
      return;
    }
    if (SET.llm && SET.llmKey) {
      ov.msg.textContent = '本地参考库没找到，改用大模型联网校对…';
      report = await llmVerify(text);
      busy(false);
      renderReport(report);
      return;
    }
    busy(false);
    toast('内置参考库里没有这篇的原文可比对（导入的文章通常如此）。可到设置里开启大模型兜底，或直接人工校对。', 4200);
  } catch (e) {
    busy(false);
    if (e.name !== 'AbortError') toast('校验失败：' + e.message, 3600);
  }
};

function renderReport(rep) {
  const box = $('#reader');
  const old = $('#reportBox');
  if (old) old.remove();
  const div = document.createElement('div');
  div.id = 'reportBox';
  div.className = 'report';
  const items = (rep.corrections || []).map((c, i) => `
    <label class="corr" style="cursor:pointer">
      <input type="checkbox" data-i="${i}" checked style="margin-top:3px">
      <span><span class="wr">${esc(c.wrong || '')}</span> → <span class="ri">${esc(c.right || '')}</span>
      ${c.reason ? `<div class="why">${esc(c.reason)}</div>` : ''}</span>
    </label>`).join('') || '<div class="corr">没有发现明显差异</div>';
  div.innerHTML = `<h4>校验报告 · ${esc(rep.source || '内置参考库')}</h4>
    ${items}
    <div class="row" style="margin-top:12px">
      <button class="btn sm primary" id="applyCorr">应用勾选项</button>
      <button class="btn sm ghost" id="closeRep">收起</button>
    </div>
    <div class="hint">网络或参考库提供的原文本身也可能有错，修正建议仅供参考，请自行甄别。</div>`;
  box.insertBefore(div, box.firstChild);
  $('#closeRep').onclick = () => div.remove();
  $('#applyCorr').onclick = () => {
    const on = $$('#reportBox input:checked').map(x => (rep.corrections || [])[+x.dataset.i]).filter(Boolean);
    if (!on.length) { toast('没有勾选任何修正'); return; }
    let text = cur.sentences.join(' ');
    for (const c of on) if (c.wrong && c.right) text = text.split(c.wrong).join(c.right);
    cur.sentences = splitSentences(text);
    renderReader();
    toast(`已应用 ${on.length} 处修正`);
  };
}

/* ---------------- 大模型兜底 ---------------- */
async function llmChat(messages, { json = false } = {}) {
  const base = (SET.llmBase || 'https://api.deepseek.com').replace(/\/+$/, '');
  const payload = {
    model: SET.llmModel || 'deepseek-chat', messages, temperature: 0.2,
    ...(json ? { response_format: { type: 'json_object' } } : {}),
  };
  let r;
  if (SERVER) {
    // 浏览器直连第三方 API 会被 CORS 拦，电脑端交给本机后端代发
    r = await fetch('/api/llm', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base, key: SET.llmKey, payload }),
    });
  } else {
    r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SET.llmKey },
      body: JSON.stringify(payload),
    });
  }
  const raw = await r.text();
  if (!r.ok) throw new Error('大模型 HTTP ' + r.status + '：' + raw.slice(0, 160));
  let j;
  try { j = JSON.parse(raw); } catch (e) { throw new Error('大模型返回不是 JSON：' + raw.slice(0, 120)); }
  const msg = j && j.choices && j.choices[0] && j.choices[0].message;
  if (!msg) throw new Error('大模型返回格式异常：' + raw.slice(0, 120));
  return msg.content || '';
}

/* 用大模型批量补译（一次 10 句，要求返回 JSON 数组，条数必须对得上） */
async function llmTranslateBatch(texts) {
  const sys = '你是双语平行阅读的翻译助手。把用户给的 JSON 数组里的每一句原文翻成通顺自然的目标语言，'
    + '贴合四六级阅读语境，长句可合理拆分但不要合并句号。'
    + '只输出 JSON：{"zh":["第1句译文","第2句译文", …]}，条数必须与输入完全一致，不要解释。';
  const out = await llmChat([
    { role: 'system', content: sys },
    { role: 'user', content: JSON.stringify(texts) },
  ], { json: true });
  let j = null;
  try { j = JSON.parse(out); } catch (e) {
    const m = out.match(/\{[\s\S]*\}/);
    if (m) { try { j = JSON.parse(m[0]); } catch (e2) {} }
  }
  if (!j || !Array.isArray(j.zh) || j.zh.length !== texts.length) return null;
  return j.zh.map(x => String(x || '').trim());
}

async function llmVerify(text) {
  const sys = '你是原文校对助手。比对用户文本与参考原文，只输出 JSON：'
    + '{"found":true/false,"source":"","corrections":[{"wrong":"","right":"","reason":""}]}。'
    + '找不到原文必须 found=false，不得编造。';
  const out = await llmChat([{ role: 'system', content: sys }, { role: 'user', content: text.slice(0, 6000) }], { json: true });
  try { return JSON.parse(out); } catch (e) { return { found: false }; }
}

/* ---------------- 设置 ---------------- */
function paintSettings() {
  $('#llmBase').value = SET.llmBase || '';
  $('#llmKey').value = SET.llmKey || '';
  $('#llmModel').value = SET.llmModel || '';
  $('#swLLM').classList.toggle('on', !!SET.llm);
  $('#swFreeTrans').classList.toggle('on', SET.freeTrans !== false);
  $('#swFreeDict').classList.toggle('on', SET.freeDict !== false);
  const sel = $('#ocrMode');
  if (sel) sel.value = SET.ocrMode || 'auto';
  const tag = $('#ocrTag');
  if (tag) {
    const ok = hasNativeOcr();
    tag.textContent = ok ? '本机离线 OCR 已就绪' : (SERVER ? '电脑本机 OCR 已就绪' : '无本机引擎');
    tag.style.color = ok || SERVER ? 'var(--accent-3)' : 'var(--muted)';
  }
}
$('#swLLM').onclick = () => { SET.llm = !SET.llm; store.settings = SET; paintSettings(); toast(SET.llm ? '大模型兜底已开启' : '大模型兜底已关闭'); };
$('#swFreeTrans').onclick = () => { SET.freeTrans = SET.freeTrans === false; store.settings = SET; paintSettings(); };
$('#swFreeDict').onclick = () => { SET.freeDict = SET.freeDict === false; store.settings = SET; paintSettings(); };
$('#ocrMode').onchange = () => {
  SET.ocrMode = $('#ocrMode').value;
  store.settings = SET;
  toast('识别引擎：' + $('#ocrMode').selectedOptions[0].textContent);
};
$('#btnSaveLLM').onclick = () => {
  SET.llmBase = $('#llmBase').value.trim() || 'https://api.deepseek.com';
  SET.llmKey = $('#llmKey').value.trim();
  SET.llmModel = $('#llmModel').value.trim() || 'deepseek-chat';
  store.settings = SET;
  toast('已保存');
};

document.getElementById('diagCopy') && (document.getElementById('diagCopy').onclick = async () => {
  const lines = ['版本: ' + BUILD_VER + ' / ' + (SERVER ? '桌面端' : '手机端')];
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    lines.push('health: ' + (await r.text()));
  } catch (e) { lines.push('health: 不可达'); }
  lines.push('在线: ' + (navigator.onLine ? '是' : '否'));
  try {
    const t0 = Date.now();
    const zh = await youdaoBatch(['Play may be the answer.'], null);
    lines.push('有道: ' + (zh ? 'OK ' + (Date.now() - t0) + 'ms' : '返回空/条数不对'));
  } catch (e) { lines.push('有道: ' + e.message); }
  try {
    const zh = await API.gtranslate('Play may be the answer.', null);
    lines.push('谷歌: OK');
  } catch (e) { lines.push('谷歌: ' + e.message); }
  if (SET.llm && SET.llmKey) {
    try {
      const t0 = Date.now();
      const txt = await llmChat([{ role: 'user', content: '只回复 OK' }]);
      lines.push('大模型: OK ' + (Date.now() - t0) + 'ms ' + String(txt).slice(0, 20));
    } catch (e) { lines.push('大模型: ' + e.message); }
  } else { lines.push('大模型: 未启用'); }
  const txt = lines.join('\n');
  try {
    await navigator.clipboard.writeText(txt);
    toast('诊断信息已复制，直接粘给我就行', 3200);
  } catch (e) {
    const box = document.getElementById('testOut');
    if (box) box.textContent = txt;
    toast('已显示在下方（复制失败，手动选中）', 3600);
  }
});

$('#btnTest').onclick = async () => {
  const base = ($('#llmBase').value.trim() || 'https://api.deepseek.com').replace(/\/+$/, '');
  const key = $('#llmKey').value.trim();
  const model = $('#llmModel').value.trim() || 'deepseek-chat';
  const out = $('#testOut');
  const rows = [];
  const line = (ok, text, extra) => {
    rows.push(`<div style="margin:4px 0"><span style="color:${ok === true ? 'var(--accent-3)'
      : ok === false ? 'var(--danger)' : 'var(--txt-2)'}">${ok === true ? '✓' : ok === false ? '✕' : '…'}</span> ${text}`
      + (extra ? `<div style="color:var(--txt-3);font-size:12px;margin-left:18px">${esc(extra)}</div>` : '') + '</div>');
    out.innerHTML = rows.join('');
  };

  rows.length = 0;
  line(null, '① 设备网络 / 本机服务');
  if (!navigator.onLine) { line(false, '设备离线'); return; }

  if (SERVER) {
    try {
      const t = Date.now();
      const r = await fetch('/api/health', { cache: 'no-store' });
      const j = await r.json();
      line(true, `本机服务正常（${Date.now() - t} ms）`, `文章 ${j.papers} 篇 · OCR ${j.ocr ? '可用' : '不可用'}`);
    } catch (e) {
      line(false, '本机服务不可达', '请用桌面启动器打开，别直接拖 index.html 进浏览器');
      return;
    }
  } else {
    line(true, '手机端直连模式（无本机服务）');
  }

  line(null, '② 有道翻译');
  try {
    const t = Date.now();
    const zh = await youdaoBatch(['Play may be the answer.'], null);
    if (zh) line(true, `有道可用（${Date.now() - t} ms）`, zh[0]);
    else line(false, '有道返回为空或条数不对');
  } catch (e) {
    line(false, '有道不可用：' + e.message, /限流|411|108/.test(e.message)
      ? '触发了频率限制，等 1–2 分钟再试，或继续看第 ③ 步' : '');
  }

  line(null, '③ 谷歌翻译（备用）');
  try {
    const t = Date.now();
    const zh = await API.gtranslate('Play may be the answer.', null);
    line(true, `谷歌可用（${Date.now() - t} ms）`, zh);
  } catch (e) {
    line(false, '谷歌不可用：' + e.message, '国内网络常被重置，属正常现象，有道能用就行');
  }

  line(null, '④ 大模型（兜底，可选）');
  if (!key) {
    line(null, '没填 API Key，跳过（只靠免费接口就够用）');
    return;
  }
  const t0 = Date.now();
  try {
    const txt = await llmChat([{ role: 'user', content: '只回复 OK 两个字母' }]);
    line(true, `大模型连通（${Date.now() - t0} ms，模型 ${model}）`, (txt || '').slice(0, 40));
  } catch (e) {
    const ms = Date.now() - t0;
    const m = e.message || '';
    let hint = '';
    if (/401|403/.test(m)) hint = '密钥无效或无权限：确认 Key 没多空格、没贴错';
    else if (/404/.test(m)) hint = '地址不对：DeepSeek 写 https://api.deepseek.com，有的服务商要带 /v1';
    else if (/402|429/.test(m)) hint = '额度不足或被限频';
    else if (ms > 8000) hint = '超时：网络到不了这个地址，或需要代理';
    else if (/Failed to fetch|NetworkError/i.test(m)) hint = '跨域或网络不通：桌面端会自动走本机转发，手机端需服务商支持跨域';
    line(false, `大模型失败（${ms} ms）：${m}`, hint);
  }
};

/* ---------------- 生词本 ---------------- */
function renderVocab() {
  const list = store.vocab;
  const box = $('#vocabList');
  if (!list.length) { box.innerHTML = '<div class="empty">还没有生词<br>阅读时点单词，卡片里点「加入生词本」</div>'; return; }
  box.innerHTML = list.map((v, i) => `<div class="list-item">
      <div style="flex:1;min-width:0">
        <div class="lw">${esc(v.word)} <span class="lp">${esc(v.ph || '')}</span>
          ${v.high ? '<span class="pill hi">高频</span>' : ''}</div>
        <div class="lc">${esc((v.cn || '').replace(/\n/g, ' '))}</div>
        ${v.ctx ? `<div class="lctx">“…${esc(v.ctx)}”</div>` : ''}
      </div>
      <button class="btn sm danger" data-i="${i}">删</button>
    </div>`).join('');
  $$('#vocabList button').forEach(b => {
    b.onclick = () => {
      const l = store.vocab;
      l.splice(+b.dataset.i, 1);
      store.vocab = l;
      renderVocab();
      toast('已删除');
    };
  });
}
$('#vocabCopy').onclick = async () => {
  const list = store.vocab;
  if (!list.length) { toast('生词本是空的'); return; }
  const txt = list.map(v => `${v.word}\t${v.ph || ''}\t${(v.cn || '').replace(/\s+/g, ' ')}`).join('\n');
  try { await navigator.clipboard.writeText(txt); toast('已复制 ' + list.length + ' 个词'); }
  catch (e) { toast('复制失败，可长按选择文本'); }
};
function vocabTxt() {
  const list = store.vocab;
  const head = `para-reader · 生词本  (${new Date().toLocaleDateString()})  共 ${list.length} 词\r\n\r\n`;
  return head + list.map((v, i) => {
    const lines = [`${i + 1}. ${v.word}${v.ph ? '  /' + v.ph + '/' : ''}`
      + `  ${v.high ? '[高频]' : ''}`];
    if (v.pos) lines.push('   词性：' + v.pos);
    if (v.cn) lines.push('   释义：' + (v.cn || '').replace(/\s+/g, ' '));
    if (v.ctx) lines.push('   原句：' + v.ctx);
    return lines.join('\r\n');
  }).join('\r\n\r\n');
}

$('#vocabExport').onclick = async () => {
  const list = store.vocab;
  if (!list.length) { toast('生词本是空的'); return; }
  const txt = vocabTxt();
  const name = 'para-reader生词本_' + new Date().toISOString().slice(0, 10) + '.txt';
  try {
    const blob = new Blob(['\ufeff' + txt], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    toast('已导出 ' + name);
  } catch (e) {
    try { await navigator.clipboard.writeText(txt); toast('当前环境不支持下载，已复制全部生词'); }
    catch (e2) { toast('导出失败：' + e.message, 4000); }
  }
};

$('#vocabClear').onclick = () => {
  if (!store.vocab.length) return;
  if (!confirm('清空全部生词？')) return;
  store.vocab = [];
  renderVocab();
  toast('已清空');
};

/* ---------------- 导入：PDF / 拍照 ---------------- */
const SERVER = location.protocol.startsWith('http');
$('#pickPdf').onclick = () => $('#filePdf').click();

const PDF_HARD_LIMIT = 80 * 1024 * 1024;   // 超过这个体积直接不解析
const PDF_WARN_LIMIT = 25 * 1024 * 1024;   // 超过给一次确认
$('#pickPhoto').onclick = () => $('#fileImg').click();

$('#filePdf').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  const mb = f.size / 1048576;
  if (f.size > PDF_HARD_LIMIT) {
    toast(`这个 PDF 有 ${mb.toFixed(0)} MB，手机上解析必定内存不足。请先按套拆分（每套 1–3 MB）再导入`, 6000);
    e.target.value = '';
    return;
  }
  if (f.size > PDF_WARN_LIMIT) {
    const ok = confirm(`这个 PDF 有 ${mb.toFixed(0)} MB。手机上解析大文件容易卡住甚至闪退，`
      + `建议先按套拆分到 3 MB 以内。\n\n仍要试试吗？`);
    if (!ok) { e.target.value = ''; return; }
  }
  busy(true, '正在解析 PDF…');
  try {
    if (SERVER) {
      const buf = await f.arrayBuffer();
      const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
      const r = await apiPost('/api/pdf', { name: f.name, b64 });
      busy(false);
      if (r && r.text) {
        $('#impText').value = r.text;
        toast(`已提取 ${r.pages} 页，${r.mode}；请先校对再保存`);
        go('import');
      } else toast('没提取到文字（可能是纯图片扫描件）');
    } else {
      const text = await pdfTextLocal(f);
      busy(false);
      if (text.trim()) { $('#impText').value = text; toast('已抽取文字层，请先校对'); }
      else toast('这份 PDF 没有文字层（扫描件），请改用拍照识别', 3600);
    }
  } catch (err) {
    busy(false);
    toast('解析失败：' + err.message, 3600);
  }
  e.target.value = '';
};

$('#fileImg').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  busy(true, '正在处理图片…');
  try {
    const b64 = await prepImage(f).catch(() => toB64(f));
    ov.msg.textContent = '正在识别图片…';
    const text = await ocrImage(b64);
    busy(false);
    if (text && text.trim()) {
      $('#impText').value = text;
      toast('识别完成（' + ocrEngineName() + '），请先校对');
      go('import');
    } else toast('没识别出文字，换个清楚点的照片试试', 3600);
  } catch (err) { busy(false); toast('识别失败：' + err.message, 3600); }
  e.target.value = '';
};

/* ---- OCR 引擎：优先本机离线（APK 内置 Tesseract），其次桌面端本机，最后联网视觉模型 ---- */
function hasNativeOcr() {
  return !!(window.C4Native && window.C4Native.hasOcr && window.C4Native.hasOcr() === '1');
}
function ocrEngineName() {
  const m = store.settings.ocrMode || 'auto';
  if (m === 'offline' && hasNativeOcr()) return '本机离线';
  if (hasNativeOcr()) return '本机离线';
  if (SERVER) return '电脑本机';
  return '联网视觉模型';
}
/* 把照片处理成「灰度 + 自动色阶 + 去掉四周白边」，Tesseract 对这类图识别率明显更高 */
async function prepImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = url;
    });
    const MAXW = 1800;
    const scale = Math.min(1, MAXW / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.width * scale);
    cv.height = Math.round(img.height * scale);
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, cv.width, cv.height);
    const d = cx.getImageData(0, 0, cv.width, cv.height);
    const px = d.data;
    // 灰度
    for (let i = 0; i < px.length; i += 4) {
      const g = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) | 0;
      px[i] = px[i + 1] = px[i + 2] = g;
    }
    // 自动色阶：把 2% / 98% 分位拉成 0 / 255
    const hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) hist[px[i]]++;
    const total = px.length / 4;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > total * 0.02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > total * 0.02) { hi = v; break; } }
    if (hi - lo > 24) {
      const k = 255 / (hi - lo);
      for (let i = 0; i < px.length; i += 4) {
        let v = (px[i] - lo) * k;
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        px[i] = px[i + 1] = px[i + 2] = v;
      }
    }
    // 裁掉四周的纯白/纯黑边
    const W = cv.width, H = cv.height;
    const dark = (x, y) => px[(y * W + x) * 4] < 190;
    let top = 0, bottom = H - 1, left = 0, right = W - 1;
    const rowHasInk = y => { for (let x = 0; x < W; x += 3) if (dark(x, y)) return true; return false; };
    const colHasInk = x => { for (let y = 0; y < H; y += 3) if (dark(x, y)) return true; return false; };
    while (top < H * 0.3 && !rowHasInk(top)) top++;
    while (bottom > H * 0.7 && !rowHasInk(bottom)) bottom--;
    while (left < W * 0.3 && !colHasInk(left)) left++;
    while (right > W * 0.7 && !colHasInk(right)) right--;
    const pad = 12;
    top = Math.max(0, top - pad); left = Math.max(0, left - pad);
    bottom = Math.min(H - 1, bottom + pad); right = Math.min(W - 1, right + pad);
    const w2 = right - left + 1, h2 = bottom - top + 1;
    if (w2 > 200 && h2 > 200) {
      const cv2 = document.createElement('canvas');
      cv2.width = w2; cv2.height = h2;
      cv2.getContext('2d').drawImage(cv, left, top, w2, h2, 0, 0, w2, h2);
      return cv2.toDataURL('image/jpeg', 0.92).split(',')[1];
    }
    return cv.toDataURL('image/jpeg', 0.92).split(',')[1];
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function ocrImage(b64) {
  const mode = store.settings.ocrMode || 'auto';
  if (mode !== 'online' && hasNativeOcr()) {
    ov.msg.textContent = '本机离线识别中（首次约 3–8 秒）…';
    const t = window.C4Native.recognize(b64);
    if (t && t.trim()) return t;
    if (mode === 'offline') throw new Error('本机识别没出文字');
  }
  if (SERVER && mode !== 'offline') {
    const r = await apiPost('/api/ocr', { b64 });
    return (r && r.text) || '';
  }
  return await ocrVision(b64);
}

async function ocrVision(b64) {
  const cfg = store.settings;
  if (!cfg.llm) throw new Error('本机识别不可用，且没开启联网识别（设置里可开）');
  ov.msg.textContent = '联网识别中…';
  const ctl = newCtl();
  const msg = await llmChat([
    { role: 'system', content: '你是 OCR 引擎。只输出图片里的英文原文，逐段输出，不要翻译、不要解释、不要加任何标注。' },
    { role: 'user', content: [{ type: 'text', text: '提取这张图片里的原文。' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } }] },
  ], { ctl, temp: 0 });
  return (msg || '').trim();
}

function toB64(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1]);
    fr.onerror = rej;
    fr.readAsDataURL(file);
  });
}

async function pdfTextLocal(file) {
  // 用 pdf.js（若有内置则用内置，否则从 CDN 取）
  await ensurePdfJs();
  const buf = await file.arrayBuffer();
  const doc = await window.pdfjsLib.getDocument({ data: buf }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    ov.msg.textContent = `正在读取第 ${i} / ${doc.numPages} 页…`;
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    const line = tc.items.map(x => x.str).join(' ').replace(/\s+/g, ' ');
    if (line.trim().length > 30) out.push(line.trim());
  }
  if (out.join('').length < 200 && (hasNativeOcr() || SERVER)) {
    // 没有文字层（扫描件）→ 逐页渲染成图片再 OCR
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      ov.msg.textContent = `扫描件：正在识别第 ${i} / ${doc.numPages} 页…`;
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 2 });
      const cv = document.createElement('canvas');
      cv.width = vp.width; cv.height = vp.height;
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      const b64 = cv.toDataURL('image/jpeg', 0.9).split(',')[1];
      const t = await ocrImage(b64);
      if (t && t.trim()) pages.push(t.trim());
    }
    return pages.join('\n\n');
  }
  return out.join('\n\n');
}

function ensurePdfJs() {
  if (window.pdfjsLib) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'lib/pdf.min.js';
    s.onload = () => {
      try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js'; } catch (e) {}
      res();
    };
    s.onerror = () => rej(new Error('pdf.js 没找到（lib/pdf.min.js）'));
    document.head.appendChild(s);
  });
}

$('#impSave').onclick = () => {
  const t = $('#impText').value.trim();
  if (!t) { toast('先导入或粘贴一段英文'); return; }
  const mine = store.mine;
  const title = prompt('给这篇文章起个名字：', '导入文章 ' + (mine.length + 1)) || '导入文章 ' + (mine.length + 1);
  mine.unshift({ title, text: t, at: Date.now() });
  store.mine = mine;
  renderMine();
  openMine(0);
  toast('已保存到本机');
};
$('#impClear').onclick = () => { $('#impText').value = ''; };

/* ---------------- 后端接口（仅桌面端） ---------------- */
async function apiPost(path, body) {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

/* ---------------- 启动 ---------------- */
function boot() {
  initLibrary();
  renderLibrary();
  renderVocab();
  paintSettings();
  $('#modeBtn').textContent = SET.mode === 'both' ? '中英对照' : '纯英文';
  $('#modeBtn').classList.toggle('on', SET.mode === 'both');
  $('#layoutBtn').classList.toggle('on', SET.layout === 'col');
  document.documentElement.style.setProperty('--fs', SET.fs + 'px');
  document.documentElement.style.setProperty('--zh', Math.round(SET.fs * 0.84) + 'px');
  const last = store.last;
  if (last && last.type === 'paper') {
    const p = PAPERS.find(x => x.label === last.label);
    if (p && p.sections[last.idx]) openSection(p, last.idx);
  }
  if (navigator.onLine === false) $('#netDot').style.background = 'var(--danger)';
  window.addEventListener('online', () => { $('#netDot').style.background = 'var(--accent-3)'; toast('网络已恢复'); });
  window.addEventListener('offline', () => { $('#netDot').style.background = 'var(--danger)'; toast('已离线：只能看已缓存的文章和生词', 3200); });
  if ('serviceWorker' in navigator) {
    if (SERVER) {
      // 电脑端不用 SW：它的缓存会把旧版 app.js / data.js 一直喂给窗口
      navigator.serviceWorker.getRegistrations()
        .then(rs => rs.forEach(r => r.unregister())).catch(() => {});
      if (window.caches) caches.keys().then(ks => ks.forEach(k => caches.delete(k))).catch(() => {});
    } else if (location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
  if (location.protocol.startsWith('http')) {
    const ping = async () => {
    try {
      await fetch('/api/ping', { cache: 'no-store' });
      setSrvState(true);
    } catch (e) { setSrvState(false); }
  };
    ping();
    setInterval(ping, 15000);
  }
  const qs = new URLSearchParams(location.search);
  if (qs.get('open')) {                       // 调试钩子：?open=2021,6,1,2
    const [y, m, st, k] = qs.get('open').split(',');
    const p = PAPERS.find(x => String(x.year) === y && String(x.month) === m && String(x.set) === st);
    if (p) openSection(p, +(k || 0));
  }
  if (qs.get('demo')) {
    const p = PAPERS.find(x => String(x.year) === qs.get('demo').split(',')[0])
      || PAPERS[0];
    openSection(p, 2);
  }
  // 版式预览钩子（离线、不联网）：?auto=trans 填占位译文 / ?auto=word 弹卡片
  if (qs.get('auto') === 'trans' && cur) {
    const tr = store.trans;
    cur.sentences.forEach((s, i) => { tr[cur.key + ':i' + i] = '示例译文（第 ' + (i + 1) + ' 句，仅用于版式预览）。'; });
    cur.paint = tr;
    store.trans = tr;
    const key = cur.key;
    cur.sentences.forEach((s, i) => { tr[key + ':' + i] = tr[key + ':i' + i]; });
    store.trans = tr;
    renderReader();
  }
  if (qs.get('auto') === 'answers') {
    setTimeout(() => { try { autoFillAnswers(); } catch (e) { toast('填充失败：' + e.message); } }, 500);
  }
  clog('boot ' + BUILD_VER + ' papers=' + (window.CET4_DATA && CET4_DATA.papers ? CET4_DATA.papers.length : 'none')
    + ' dict=' + (window.CET4_DICT ? CET4_DICT.length : 'none')
    + ' answers=' + Object.keys(window.CET4_ANSWERS || {}).length
    + ' server=' + SERVER + ' title=' + document.title);
  const bt = document.getElementById('buildTag');
  if (bt) bt.textContent = BUILD_VER;
  if (qs.get('view')) { setTimeout(() => go(qs.get('view')), 60); }
  if (qs.get('noanim')) {
    const st = document.createElement('style');
    st.textContent = '*{animation:none!important;transition:none!important}';
    document.head.appendChild(st);
  }
  if (qs.get('auto') === 'both') {
    setTimeout(() => { const b = $('#autoFill'); if (b) b.click(); }, 500);
    setTimeout(() => { const t = $('#transBtn'); if (t) t.click(); }, 1600);
  }
  if (qs.get('auto') === 'fill') {
    setTimeout(() => { const b = $('#autoFill'); if (b) b.click(); }, 700);
  }
  if (qs.get('auto') === 'translate') {
    setTimeout(() => { const b = $('#transBtn'); if (b) b.click(); }, 900);
  }
  const aw = (qs.get('auto') || '');
  if (aw === 'word' || aw.startsWith('word:')) {
    const w = aw.startsWith('word:') ? decodeURIComponent(aw.slice(5)) : 'business';
    setTimeout(() => showWordCard(w, null), 400);
  }
}
boot();
})();
