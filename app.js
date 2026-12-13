const HH = 26, RH = 48, MIN = 16; // header sizes must match style.css
const $ = id => document.getElementById(id);
const grid = $('grid'), cells = $('cells'), editor = $('editor'), menu = $('menu'), palette = $('palette');

// ---- Rich text: only basic formatting survives (pasted pages, hand-edited data.js) ----
const TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'BR', 'DIV', 'P', 'SPAN', 'UL', 'OL', 'LI']);
const DROP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'SVG', 'MATH']);
const STYLES = ['font-weight', 'font-style', 'text-decoration', 'text-decoration-line'];
function sanitize(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  for (const el of t.content.querySelectorAll('*')) {
    if (!TAGS.has(el.tagName)) {
      el.replaceWith(...(DROP.has(el.tagName.toUpperCase()) ? [] : el.childNodes));
      continue;
    }
    const keep = STYLES.map(p => [p, el.style.getPropertyValue(p)]).filter(([, v]) => v && v !== 'initial' && !/url\(/i.test(v));
    for (const a of [...el.attributes]) el.removeAttribute(a.name);
    for (const [p, v] of keep) el.style.setProperty(p, v);
  }
  const out = document.createElement('div');
  out.append(t.content);
  return out.innerHTML;
}
console.assert(
  sanitize('<b onclick="x()">a</b><script>bad()</script><img src=x onerror=y()><span style="font-weight: bold; color: red; background: url(x)">c</span>')
    === '<b>a</b><span style="font-weight: bold;">c</span>', 'sanitize');
const escapeHtml = text => Object.assign(document.createElement('div'), { textContent: text }).innerHTML;
function plainText(html) {
  const t = document.createElement('template');
  t.innerHTML = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li)>/gi, '$&\n');
  return t.content.textContent.replace(/\n$/, '');
}

// ---- Data ----
// cells: "row,col" -> html. fmt: "row,col" -> {bg, align, valign, size}. merges: [{r0,c0,r1,c1}].
// All sparse: only cells with content/format and only resized rows/columns are stored.
const data = {}, fmt = {};
const sizes = { rows: {}, cols: {} };
let merges = [], cover = {}; // cover: "row,col" -> the merge that contains it
const R = { s: sizes.rows, d: 26 }, C = { s: sizes.cols, d: 120 };
const key = (r, c) => `${r},${c}`;
const DEFAULTS = { bg: '', align: 'left', valign: 'top', size: 13 };
const VALIGN = { top: 'flex-start', middle: 'center', bottom: 'flex-end' };
// Palette fills are saved as their light hex and drawn with a per-theme CSS variable (style.css).
const FILLS = {
  '#f1f3f5': 'gray', '#fde2e1': 'red', '#fdebd3': 'orange', '#fff4c2': 'yellow', '#e3f4dc': 'green',
  '#d9f0ef': 'teal', '#dbe9fb': 'blue', '#e8e1f7': 'violet', '#f6dfee': 'pink',
};
const fillVar = bg => FILLS[bg.toLowerCase()] && `var(--fill-${FILLS[bg.toLowerCase()]})`;
// Any other hex (hand-edited data.js) is drawn as is, with dark text so it stays readable.
const fillStyle = bg => !bg ? { bg: '', color: '' } : fillVar(bg) ? { bg: fillVar(bg), color: '' } : { bg, color: '#1f2328' };

function cleanFmt(f = {}) {
  const o = {};
  if (/^#[0-9a-f]{6}$/i.test(f.bg)) o.bg = f.bg;
  if (['left', 'center', 'right'].includes(f.align)) o.align = f.align;
  if (Object.hasOwn(VALIGN, f.valign ?? '')) o.valign = f.valign;
  if (Number(f.size) >= 8 && Number(f.size) <= 72) o.size = Number(f.size);
  return o;
}

const size = (ax, i) => ax.s[i] ?? ax.d;
function start(ax, i) {
  let p = i * ax.d;
  for (const k in ax.s) if (+k < i) p += ax.s[k] - ax.d;
  return p;
}
function indexAt(ax, x) {
  let p = 0, i = 0;
  for (const k of Object.keys(ax.s).map(Number).sort((a, b) => a - b)) {
    if (x < p + (k - i) * ax.d) break;
    p += (k - i) * ax.d;
    if (x < p + ax.s[k]) return k;
    p += ax.s[k];
    i = k + 1;
  }
  return i + Math.floor((x - p) / ax.d);
}
{
  const t = { s: { 2: 50 }, d: 10 };
  console.assert(start(t, 3) === 70 && start(t, 2) === 20, 'start');
  console.assert([15, 25, 69, 70, 80].map(x => indexAt(t, x)).join() === '1,2,2,3,4', 'indexAt');
}

function colName(c) {
  let s = '';
  for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s;
  return s;
}
console.assert([0, 25, 26, 701, 702].map(colName).join() === 'A,Z,AA,ZZ,AAA', 'colName');

// ---- Ranges and merges ----
const intersects = (a, b) => a.r0 <= b.r1 && b.r0 <= a.r1 && a.c0 <= b.c1 && b.c0 <= a.c1;
const sameRange = (a, b) => a.r0 === b.r0 && a.c0 === b.c0 && a.r1 === b.r1 && a.c1 === b.c1;
function keysIn(s) {
  const out = [];
  for (let r = s.r0; r <= s.r1; r++) for (let c = s.c0; c <= s.c1; c++) out.push(key(r, c));
  return out;
}
function rebuildCover() {
  cover = {};
  for (const m of merges) for (const k of keysIn(m)) cover[k] = m;
}
// A selection that touches a merge grows to include all of it.
function expand(s) {
  for (let grown = true; grown;) {
    grown = false;
    for (const m of merges)
      if (intersects(m, s) && (m.r0 < s.r0 || m.c0 < s.c0 || m.r1 > s.r1 || m.c1 > s.c1)) {
        s = { r0: Math.min(s.r0, m.r0), c0: Math.min(s.c0, m.c0), r1: Math.max(s.r1, m.r1), c1: Math.max(s.c1, m.c1) };
        grown = true;
      }
  }
  return s;
}
{
  const saved = merges;
  merges = [{ r0: 1, c0: 1, r1: 2, c1: 3 }];
  console.assert(sameRange(expand({ r0: 0, c0: 0, r1: 1, c1: 1 }), { r0: 0, c0: 0, r1: 2, c1: 3 }), 'expand');
  merges = saved;
}
// Pixel box of a cell, or of the whole merge it belongs to.
function box(r, c) {
  const m = cover[key(r, c)] || { r0: r, c0: c, r1: r, c1: c };
  const x = start(C, m.c0), y = start(R, m.r0);
  return { x, y, w: start(C, m.c1 + 1) - x, h: start(R, m.r1 + 1) - y };
}

let nRows = 100, nCols = 26, editing = false, dirty = false;
let cur = { r: 0, c: 0 }, ext = { r: 0, c: 0 }, sel = { r0: 0, c0: 0, r1: 0, c1: 0 };

// ---- Saving to data.js (File System Access API; download as fallback) ----
const fileText = () => `window.GRID_DATA = ${JSON.stringify({ cells: data, fmt, merges, sizes })};\n`;
const SAVE_LABELS = { clean: 'Saved', dirty: 'Save', saving: 'Saving…', error: 'Retry' };
function saveState(state) {
  $('save').className = state;
  $('saveLabel').textContent = SAVE_LABELS[state];
}
function markDirty() {
  dirty = true;
  saveState('dirty');
}

// ---- Undo / redo: a snapshot of the sheet taken before each change ----
const undoStack = [], redoStack = [], HISTORY = 100;
const snapshot = () => JSON.stringify({ data, fmt, merges, sizes });
// Call right before changing the sheet. snap: a state taken earlier, for a change made over time (a resize drag).
function record(snap = snapshot()) {
  if (clip?.cut && !pasting) clearClip(); // any other change cancels a pending cut, as in a spreadsheet
  if (undoStack.at(-1) === snap) return; // the last step changed nothing
  undoStack.push(snap);
  if (undoStack.length > HISTORY) undoStack.shift();
  redoStack.length = 0;
  syncHistory();
}
function restore(from, to) {
  if (blocked()) return;
  if (editing) reselect(); // commits the cell being edited, which is then the first step undone
  if (!from.length) return toast(from === undoStack ? 'Nothing to undo' : 'Nothing to redo');
  to.push(snapshot());
  if (clip?.cut) clearClip(); // its cells may have moved
  const s = JSON.parse(from.pop());
  for (const [obj, src] of [[data, s.data], [fmt, s.fmt], [sizes.rows, s.sizes.rows], [sizes.cols, s.sizes.cols]]) {
    for (const k in obj) delete obj[k]; // in place: R.s and C.s point at sizes.rows and sizes.cols
    Object.assign(obj, src);
  }
  merges = s.merges;
  rebuildCover();
  markDirty();
  syncHistory();
  resize();
  reselect();
}
const undo = () => restore(undoStack, redoStack);
const redo = () => restore(redoStack, undoStack);
function syncHistory() {
  $('undo').disabled = !undoStack.length;
  $('redo').disabled = !redoStack.length;
}

// Remembers the chosen file between visits, so Save does not ask again.
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('canned-messages', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = fn(open.result.transaction('kv', mode).objectStore('kv'));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    };
  });
}

async function saveFile(chooseAgain) {
  if (editing) reselect(); // commits the cell being edited
  const text = fileText();
  saveState('saving');
  try {
    if (!window.showSaveFilePicker) {
      // shortcut: Firefox/Safari can't write files; this downloads data.js to move by hand.
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text])), download: 'data.js' });
      a.click();
      URL.revokeObjectURL(a.href);
      toast('Downloaded: move data.js to the folder of index.html');
    } else {
      let handle = chooseAgain ? null : await idb('readonly', s => s.get('file')).catch(() => null);
      if (handle && (await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') handle = null;
      if (!handle) {
        toast('Save it as data.js in the folder of index.html');
        handle = await showSaveFilePicker({ suggestedName: 'data.js', types: [{ description: 'Grid data', accept: { 'text/javascript': ['.js'] } }] });
        await idb('readwrite', s => s.put(handle, 'file'));
      }
      const w = await handle.createWritable(); // writes to a temp copy, replaced on close
      await w.write(text);
      await w.close();
      $('save').title = `Saved to ${handle.name} (Ctrl+S). Shift+click: choose another file`;
    }
    dirty = false;
    saveState('clean');
  } catch (err) {
    if (err.name === 'AbortError') return saveState(dirty ? 'dirty' : 'clean');
    console.error(err);
    saveState('error');
    toast("Couldn't save");
  }
}

addEventListener('beforeunload', e => { if (dirty || editing) e.preventDefault(); });

// ---- Rendering: pools of divs, only what is on screen exists in the DOM ----
function resize() {
  const w = start(C, nCols), h = start(R, nRows);
  cells.style.width = w + 'px';
  cells.style.height = h + 'px';
  $('rowhead').style.height = h + 'px';
  $('colhead').style.width = RH + w + 'px';
}

function paint(pool, items) {
  while (pool.children.length < items.length) pool.append(document.createElement('div'));
  [...pool.children].forEach((el, i) => {
    const it = items[i];
    el.hidden = !it;
    if (!it) return;
    const [x, y, w, h, text = '', on] = it;
    el.style.cssText = `transform:translate(${x}px,${y}px);width:${w}px;height:${h}px`;
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('on', !!on);
  });
}

// Each cell div holds an inner div, so vertical alignment works with mixed inline content.
function paintCells(items) {
  const pool = $('cellpool');
  while (pool.children.length < items.length) {
    const el = document.createElement('div');
    el.append(document.createElement('div'));
    pool.append(el);
  }
  [...pool.children].forEach((el, i) => {
    const it = items[i];
    el.hidden = !it;
    if (!it) return;
    const f = it.f || {};
    const fill = fillStyle(f.bg);
    const bg = fill.bg || (it.merged ? 'var(--bg)' : ''); // a merge covers the gridlines under it
    el.style.cssText = `transform:translate(${it.x}px,${it.y}px);width:${it.w - 1}px;height:${it.h - 1}px;`
      + `justify-content:${VALIGN[f.valign || 'top']};text-align:${f.align || 'left'};`
      + (bg ? `background:${bg};` : '') + (fill.color ? `color:${fill.color};` : '') + (f.size ? `font-size:${f.size}px;` : '');
    if (el.firstChild.innerHTML !== it.html) el.firstChild.innerHTML = it.html; // already sanitized
  });
}

function render() {
  const top = grid.scrollTop, left = grid.scrollLeft;
  const vw = grid.clientWidth - RH, vh = grid.clientHeight - HH;
  const rows = [], cols = [], lines = [], items = [], seen = new Set();
  const r0 = indexAt(R, top), c0 = indexAt(C, left);
  let r = r0, c = c0;
  for (let y = start(R, r0); y < top + vh; y += size(R, r++)) {
    rows.push([0, y, RH, size(R, r), String(r + 1), r >= sel.r0 && r <= sel.r1]);
    lines.push([left, y + size(R, r) - 1, vw, 1]);
  }
  for (let x = start(C, c0); x < left + vw; x += size(C, c++)) {
    cols.push([x, 0, size(C, c), HH, colName(c), c >= sel.c0 && c <= sel.c1]);
    lines.push([x + size(C, c) - 1, top, 1, vh]);
  }
  for (let i = r0; i < r; i++)
    for (let j = c0; j < c; j++) {
      const m = cover[key(i, j)];
      if (m && seen.has(m)) continue;
      if (m) seen.add(m);
      const k = m ? key(m.r0, m.c0) : key(i, j);
      if (!m && !data[k] && !fmt[k]) continue;
      items.push({ ...box(i, j), html: data[k] || '', f: fmt[k], merged: !!m });
    }
  // shortcut: grows only toward where you move, so size stays bounded by use.
  if (r + 50 > nRows || c + 10 > nCols) {
    nRows = Math.max(nRows, r + 100);
    nCols = Math.max(nCols, c + 20);
    resize();
  }
  paint($('rowhead'), rows);
  paint($('colpool'), cols);
  paint($('linepool'), lines);
  paintCells(items);
}

// ---- Selection and editing ----
function setCell(r, c, html) {
  record();
  if (html) data[key(r, c)] = html;
  else delete data[key(r, c)];
  markDirty();
}

function commit() {
  if (editing) {
    const html = editor.textContent.trim() ? sanitize(editor.innerHTML) : '';
    if (html !== (data[key(cur.r, cur.c)] || '')) setCell(cur.r, cur.c, html); // no undo step for an edit that changed nothing
  }
  editing = false;
  editor.classList.remove('editing');
  editor.innerHTML = '';
}

function placeEditor() {
  const b = box(cur.r, cur.c), f = fmt[key(cur.r, cur.c)] || {};
  editor.style.transform = `translate(${b.x - 1}px,${b.y - 1}px)`;
  editor.style.width = b.w + 1 + 'px';
  editor.style.height = b.h + 1 + 'px';
  editor.style.textAlign = f.align || '';
  editor.style.fontSize = f.size ? f.size + 'px' : '';
  const fill = fillStyle(f.bg);
  editor.style.setProperty('--cell-bg', fill.bg);
  editor.style.color = fill.color;
  const single = sel.r0 === sel.r1 && sel.c0 === sel.c1;
  $('range').hidden = single || !!cover[key(cur.r, cur.c)] && sameRange(cover[key(cur.r, cur.c)], sel);
  const s = box(sel.r0, sel.c0), e = box(sel.r1, sel.c1);
  $('range').style.cssText = `transform:translate(${s.x - 1}px,${s.y - 1}px);width:${e.x + e.w - s.x + 1}px;height:${e.y + e.h - s.y + 1}px`;
  markClip(); // rows and columns may have been resized
}

// Reflects the current cell's format in the toolbar.
function syncBar() {
  const f = fmt[key(cur.r, cur.c)] || {};
  $('fontSize').value = f.size || DEFAULTS.size;
  $('fillSwatch').style.setProperty('--c', fillStyle(f.bg).bg || 'var(--bg)');
  for (const b of document.querySelectorAll('#bar [data-fmt]')) b.classList.toggle('on', (f[b.dataset.fmt] || DEFAULTS[b.dataset.fmt]) === b.dataset.val);
  const m = cover[key(cur.r, cur.c)], unmerge = !!m && sameRange(m, sel);
  $('merge').classList.toggle('on', unmerge);
  $('merge').querySelector('span').textContent = $('menuMerge').textContent = unmerge ? 'Split cells' : 'Merge cells';
}

// extend: moves the far corner of the selection instead of the active cell.
function select(r, c, extend = false) {
  commit();
  r = Math.max(0, r);
  c = Math.max(0, c);
  if (extend) ext = { r, c };
  else {
    const m = cover[key(r, c)];
    cur = m ? { r: m.r0, c: m.c0 } : { r, c };
    ext = { ...cur };
  }
  sel = expand({ r0: Math.min(cur.r, ext.r), c0: Math.min(cur.c, ext.c), r1: Math.max(cur.r, ext.r), c1: Math.max(cur.c, ext.c) });
  nRows = Math.max(nRows, sel.r1 + 50);
  nCols = Math.max(nCols, sel.c1 + 10);
  resize();
  placeEditor();
  syncBar();
  editor.setAttribute('aria-label', `Cell ${colName(cur.c)}${cur.r + 1}`);
  editor.focus({ preventScroll: true });
  // Keep the moved cell visible below/right of the sticky headers.
  const b = box(r, c), vw = grid.clientWidth - RH, vh = grid.clientHeight - HH;
  if (b.y < grid.scrollTop) grid.scrollTop = b.y;
  else if (b.y + b.h > grid.scrollTop + vh) grid.scrollTop = Math.min(b.y, b.y + b.h - vh);
  if (b.x < grid.scrollLeft) grid.scrollLeft = b.x;
  else if (b.x + b.w > grid.scrollLeft + vw) grid.scrollLeft = Math.min(b.x, b.x + b.w - vw);
  render();
}

// Re-selects after a change, keeping the range.
function reselect() {
  const e = ext;
  select(cur.r, cur.c);
  if (e.r !== cur.r || e.c !== cur.c) select(e.r, e.c, true);
}

// ---- Use / Edit mode: Use is read-only, so a stray key can't overwrite a template ----
let mode = 'edit';
const compactView = matchMedia('(max-width: 560px)'); // also read-only: see "Compact view" below
const readOnly = () => mode === 'use' || compactView.matches;
// True when a change is not allowed now, after telling the user how to allow it.
function blocked() {
  if (!readOnly()) return false;
  if (compactView.matches) return toast('Widen the window to edit messages'), true;
  toast('Use mode is read-only. Switch to Edit to change messages');
  const m = $('mode');
  m.classList.remove('nudge');
  void m.offsetWidth; // restarts the animation
  m.classList.add('nudge');
  return true;
}
function setMode(m, remember = true) {
  if (editing) reselect(); // keeps an edit in progress
  mode = m;
  document.documentElement.dataset.mode = m;
  for (const b of document.querySelectorAll('#mode button')) b.setAttribute('aria-checked', b.dataset.mode === m);
  menu.hidden = palette.hidden = true;
  if (remember) localStorage.setItem('mode', m);
}

// html: content to edit; undefined keeps what is in the editor (text typed by IME or drop).
function startEdit(html) {
  if (blocked()) return;
  editing = true;
  editor.classList.add('editing');
  if (html !== undefined) editor.innerHTML = html;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
}
const editCurrent = () => startEdit(data[key(cur.r, cur.c)] || '');

// Text format: the selected text while editing, or the whole active cell otherwise.
function format(cmd) {
  if (blocked()) return;
  const wasEditing = editing;
  if (!wasEditing) {
    editCurrent();
    document.execCommand('selectAll');
  }
  document.execCommand(cmd);
  if (!wasEditing) reselect();
}

// Cell format: applies to every cell of the selection (a merge keeps it on its top-left cell).
function setFmt(prop, value) {
  if (blocked()) return;
  record();
  for (const k of keysIn(sel)) {
    const m = cover[k];
    if (m && k !== key(m.r0, m.c0)) continue;
    const f = { ...fmt[k], [prop]: value };
    if (value === DEFAULTS[prop]) delete f[prop];
    if (Object.keys(f).length) fmt[k] = f;
    else delete fmt[k];
  }
  markDirty();
  placeEditor();
  syncBar();
  render();
}

function toggleMerge() {
  if (blocked()) return;
  const m = cover[key(cur.r, cur.c)];
  if (m && sameRange(m, sel)) {
    record();
    merges = merges.filter(x => x !== m);
  } else {
    if (sel.r0 === sel.r1 && sel.c0 === sel.c1) return toast('Select several cells with Shift+click or Shift+arrows');
    const lost = keysIn(sel).filter(k => k !== key(sel.r0, sel.c0) && (data[k] || fmt[k]));
    if (lost.some(k => data[k]) && !confirm('Merging keeps only the content of the top-left cell. Continue? (Ctrl+Z undoes it)')) return;
    record();
    for (const k of lost) delete data[k], delete fmt[k];
    merges = merges.filter(x => !intersects(x, sel)).concat({ ...sel });
  }
  rebuildCover();
  markDirty();
  cur = { r: sel.r0, c: sel.c0 };
  reselect();
}

let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 1800);
}

// Shows "Copied ✓" on what was copied: a card of the compact list, or else the active cell.
function flash(el) {
  if (!el) {
    const b = box(cur.r, cur.c);
    el = $('flash');
    el.style.cssText = `left:${b.x - 1}px;top:${b.y - 1}px;width:${b.w + 1}px;height:${b.h + 1}px`;
  }
  el.classList.remove('copied');
  void el.offsetWidth; // restarts the animation
  el.classList.add('copied');
}

function copyHtml(html, el) {
  if (!html) return;
  const item = new ClipboardItem({
    'text/html': new Blob([html], { type: 'text/html' }),
    'text/plain': new Blob([plainText(html)], { type: 'text/plain' }),
  });
  navigator.clipboard.write([item]).then(() => { autoCopied = norm(plainText(html)); flash(el); }, () => toast("Couldn't copy"));
}
const copyCell = () => copyHtml(data[key(cur.r, cur.c)]);

function pasteCell(html) {
  if (blocked()) return;
  setCell(cur.r, cur.c, sanitize(html));
  reselect();
}

// ---- Cut, copy and paste of a block of cells inside the sheet: content, format and merges ----
// clip: what Ctrl+C / Ctrl+X took. A cut is a move: its cells are cleared only when it is pasted.
// autoCopied: what a click put on the clipboard; pasting still means the clip, not that cell.
let clip = null, autoCopied = null, pasting = false;
const norm = text => (text || '').replace(/\r\n/g, '\n');
const inside = (m, a) => m.r0 >= a.r0 && m.c0 >= a.c0 && m.r1 <= a.r1 && m.c1 <= a.c1;

function buildClip(cut) {
  const s = { ...sel }, cells = {}, fmts = {}, lines = [];
  for (let r = s.r0; r <= s.r1; r++) {
    const row = [];
    for (let c = s.c0; c <= s.c1; c++) {
      const k = key(r, c), rel = key(r - s.r0, c - s.c0);
      if (data[k]) cells[rel] = data[k];
      if (fmt[k]) fmts[rel] = { ...fmt[k] };
      row.push(plainText(data[k] || ''));
    }
    lines.push(row.join('\t'));
  }
  // One cell (or one merge) goes to other apps with its formatting; a block as plain text, tab between columns.
  const one = s.r0 === s.r1 && s.c0 === s.c1 || sameRange(cover[key(s.r0, s.c0)] || {}, s);
  const html = one ? data[key(s.r0, s.c0)] || '' : '';
  const text = one ? plainText(html) : lines.join('\n');
  const ms = merges.filter(m => intersects(m, s)).map(m => ({ r0: m.r0 - s.r0, c0: m.c0 - s.c0, r1: m.r1 - s.r0, c1: m.c1 - s.c0 }));
  return { s, rows: s.r1 - s.r0 + 1, cols: s.c1 - s.c0 + 1, cells, fmts, merges: ms, cut, html, text, one };
}
// In Use mode only the clipboard gets it: there is nowhere to paste.
function takeClip(cut) {
  const c = buildClip(cut);
  if (!readOnly()) {
    clip = { ...c, text: norm(c.text) };
    markClip();
  }
  return c;
}
function clearClip() {
  clip = null;
  markClip();
}
// The dashed frame around what was cut or copied.
function markClip() {
  const m = $('clipmark');
  m.hidden = !clip;
  if (!clip) return;
  const a = box(clip.s.r0, clip.s.c0), b = box(clip.s.r1, clip.s.c1);
  m.style.cssText = `transform:translate(${a.x - 1}px,${a.y - 1}px);width:${b.x + b.w - a.x + 1}px;height:${b.y + b.h - a.y + 1}px`;
}

// For the menu, which has no clipboard event to write to.
function copySel(cut) {
  if (cut && blocked()) return;
  const c = takeClip(cut), parts = { 'text/plain': new Blob([c.text], { type: 'text/plain' }) };
  if (c.html) parts['text/html'] = new Blob([c.html], { type: 'text/html' });
  navigator.clipboard.write([new ClipboardItem(parts)]).then(() => { if (c.one && !cut && c.html) flash(); }, () => toast("Couldn't copy"));
}

// The clipboard still holds what the app put there: pastes the clip. Otherwise another app's copy, into one cell.
function pasteFrom(html, text) {
  text = norm(text);
  if (clip && (text === clip.text || text === autoCopied)) return pasteClip();
  pasteCell(html || escapeHtml(text));
}

// Pastes the clip with its top-left corner on the active cell, keeping its shape.
function pasteClip() {
  if (blocked()) return;
  const { s, rows, cols, cut } = clip;
  const at = { r0: cur.r, c0: cur.c, r1: cur.r + rows - 1, c1: cur.c + cols - 1 };
  const keep = merges.filter(m => !(cut && inside(m, s))); // a cut takes its merges along
  if (keep.some(m => intersects(m, at) && !inside(m, at))) return toast("Can't paste over part of a merged cell");
  pasting = true;
  record();
  pasting = false;
  if (cut) for (const k of keysIn(s)) delete data[k], delete fmt[k];
  for (const k of keysIn(at)) delete data[k], delete fmt[k];
  const to = rel => { const [r, c] = rel.split(',').map(Number); return key(r + at.r0, c + at.c0); };
  for (const [rel, html] of Object.entries(clip.cells)) data[to(rel)] = html;
  for (const [rel, f] of Object.entries(clip.fmts)) fmt[to(rel)] = { ...f };
  merges = keep.filter(m => !intersects(m, at))
    .concat(clip.merges.map(m => ({ r0: m.r0 + at.r0, c0: m.c0 + at.c0, r1: m.r1 + at.r0, c1: m.c1 + at.c0 })));
  rebuildCover();
  markDirty();
  if (cut) clearClip(); // a move happens once; a copy can be pasted again
  select(at.r0, at.c0);
  if (rows > 1 || cols > 1) select(at.r1, at.c1, true);
}

// Inserts (delta 1) or deletes (delta -1) a row (axis 0) or column (axis 1), moving content, format, sizes and merges.
function shift(axis, at, delta) {
  if (blocked()) return;
  record();
  const move = i => (i < at ? i : delta < 0 && i === at ? null : i + delta);
  const remap = (obj, toKey) => {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      const p = k.split(',').map(Number);
      const i = move(p[toKey ? axis : 0]);
      if (i === null) continue;
      p[toKey ? axis : 0] = i;
      out[p.join()] = v;
    }
    for (const k in obj) delete obj[k];
    Object.assign(obj, out);
  };
  remap(data, true);
  remap(fmt, true);
  remap(axis ? sizes.cols : sizes.rows, false);
  const [a0, a1] = axis ? ['c0', 'c1'] : ['r0', 'r1'];
  for (const m of merges) {
    if (delta > 0) {
      if (at <= m[a0]) m[a0]++, m[a1]++;
      else if (at <= m[a1]) m[a1]++;
    } else if (at < m[a0]) m[a0]--, m[a1]--;
    else if (at <= m[a1]) m[a1]--;
  }
  merges = merges.filter(m => m.r1 >= m.r0 && m.c1 >= m.c0 && (m.r1 > m.r0 || m.c1 > m.c0));
  rebuildCover();
  markDirty();
  select(cur.r, cur.c);
}
const okToDelete = (axis, i, label) =>
  !Object.keys(data).some(k => +k.split(',')[axis] === i) || confirm(`Delete ${label}? It has content.`);

const ACTIONS = {
  edit: editCurrent,
  cut: () => copySel(true),
  copy: () => copySel(false),
  paste: async () => {
    try {
      const [item] = await navigator.clipboard.read();
      const get = async type => item.types.includes(type) ? (await item.getType(type)).text() : '';
      pasteFrom(await get('text/html'), await get('text/plain'));
    } catch {
      toast("Couldn't read the clipboard");
    }
  },
  clear: () => {
    if (blocked()) return;
    record();
    for (const k of keysIn(sel)) delete data[k];
    markDirty();
    reselect();
  },
  merge: toggleMerge,
  insRow: () => shift(0, cur.r, 1),
  insCol: () => shift(1, cur.c, 1),
  delRow: () => okToDelete(0, cur.r, `row ${cur.r + 1}`) && shift(0, cur.r, -1),
  delCol: () => okToDelete(1, cur.c, `column ${colName(cur.c)}`) && shift(1, cur.c, -1),
  resetSize: () => { if (blocked()) return; record(); delete sizes.rows[cur.r]; delete sizes.cols[cur.c]; markDirty(); reselect(); },
};

// ---- Keyboard ----
const MOVES = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], Enter: [1, 0], Tab: [0, 1] };
const SHORTCUTS = { b: 'bold', i: 'italic', u: 'underline' };

// Next cell from the active one, stepping over a merge.
function step(dr, dc) {
  const m = cover[key(cur.r, cur.c)];
  return [dr > 0 ? (m ? m.r1 : cur.r) + 1 : cur.r + dr, dc > 0 ? (m ? m.c1 : cur.c) + 1 : cur.c + dc];
}

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveFile(e.shiftKey);
  }
  if (e.key === 'Escape') menu.hidden = palette.hidden = true;
});

editor.addEventListener('keydown', e => {
  const k = e.key, back = e.shiftKey ? -1 : 1, ctrl = e.ctrlKey || e.metaKey;
  if (editing) {
    if (k === 'Enter' && e.altKey) {
      e.preventDefault();
      document.execCommand('insertLineBreak');
    } else if (k === 'Enter' || k === 'Tab') {
      e.preventDefault();
      commit();
      select(...step(MOVES[k][0] * back, MOVES[k][1] * back));
    } else if (k === 'Escape') {
      editing = false;
      reselect(); // drops the edit
    }
    return; // arrows and Ctrl+B/I/U work natively while editing
  }
  if (MOVES[k]) {
    e.preventDefault();
    const [dr, dc] = MOVES[k];
    if (e.shiftKey && k.startsWith('Arrow')) select(ext.r + dr, ext.c + dc, true);
    else if (k === 'Enter' || k === 'Tab') select(...step(dr * back, dc * back));
    else select(...step(dr, dc));
  } else if (ctrl && ['z', 'y'].includes(k.toLowerCase())) { // while editing, the browser's own text undo works instead
    e.preventDefault();
    (k.toLowerCase() === 'y' || e.shiftKey ? redo : undo)();
  } else if (ctrl && SHORTCUTS[k.toLowerCase()]) {
    e.preventDefault();
    format(SHORTCUTS[k.toLowerCase()]);
  } else if (k === 'F2') {
    e.preventDefault();
    editCurrent();
  } else if (k === 'Delete' || k === 'Backspace') {
    e.preventDefault();
    ACTIONS.clear();
  } else if (k === 'Escape') {
    clearClip(); // drops what was cut or copied
  } else if (k.length === 1 && !ctrl && !e.altKey) startEdit(''); // the key itself is then typed
});

// Anything else that changes the text (IME, drop) starts editing with it.
editor.addEventListener('input', () => { if (!editing) startEdit(); });
editor.addEventListener('beforeinput', e => { if (readOnly()) e.preventDefault(); }); // typing, drop, IME
// Ctrl+C / Ctrl+X on the selection (while editing, they work on the text as usual).
function onCopy(e, cut) {
  if (editing) return;
  e.preventDefault();
  if (cut && blocked()) return;
  const c = takeClip(cut);
  if (c.html) e.clipboardData.setData('text/html', c.html);
  e.clipboardData.setData('text/plain', c.text);
  if (c.one && c.html && !cut) flash();
}
editor.addEventListener('copy', e => onCopy(e, false));
editor.addEventListener('cut', e => onCopy(e, true));
editor.addEventListener('paste', e => {
  e.preventDefault();
  const html = e.clipboardData.getData('text/html');
  const text = e.clipboardData.getData('text/plain');
  if (!editing) return pasteFrom(html, text);
  if (html) document.execCommand('insertHTML', false, sanitize(html));
  else document.execCommand('insertText', false, text);
});

// ---- Toolbar ----
$('bar').addEventListener('mousedown', e => { if (e.target.tagName !== 'SELECT') e.preventDefault(); }); // keeps focus and text selection
$('bar').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.mode) setMode(b.dataset.mode);
  else if (b.id === 'save') saveFile(e.shiftKey);
  else if (b.id === 'undo') undo();
  else if (b.id === 'redo') redo();
  else if (b.id === 'help') openGuide();
  else if (b.id === 'theme') setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  else if (b.id === 'merge') toggleMerge();
  else if (b.id === 'fill') {
    const r = b.getBoundingClientRect();
    palette.style.left = r.left + 'px';
    palette.style.top = r.bottom + 4 + 'px';
    palette.hidden = !palette.hidden;
  } else if (b.dataset.fmt) setFmt(b.dataset.fmt, b.dataset.val);
  else if (b.dataset.cmd) format(b.dataset.cmd);
});
$('fontSize').addEventListener('change', e => {
  if (editing) reselect();
  setFmt('size', Number(e.target.value));
  editor.focus({ preventScroll: true });
});
palette.addEventListener('mousedown', e => e.preventDefault());
palette.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  palette.hidden = true;
  setFmt('bg', b.dataset.bg);
});

// ---- Mouse: drag to pan, click to select+copy, Shift+click to extend, drag header edges to resize ----
function cellAt(e) {
  const b = cells.getBoundingClientRect();
  return [indexAt(R, e.clientY - b.top), indexAt(C, e.clientX - b.left)];
}

// Returns the row/column whose far edge is under the pointer in a header, if any.
function edgeAt(e) {
  if (readOnly()) return null;
  const head = e.target.closest?.('#colpool, #rowhead');
  if (!head) return null;
  const isCol = head.id === 'colpool', ax = isCol ? C : R, b = head.getBoundingClientRect();
  const p = isCol ? e.clientX - b.left : e.clientY - b.top;
  const i = indexAt(ax, p), from = start(ax, i);
  if (from + size(ax, i) - p <= 5) return { ax, i, cursor: isCol ? 'col-resize' : 'row-resize' };
  if (p - from <= 4 && i > 0) return { ax, i: i - 1, cursor: isCol ? 'col-resize' : 'row-resize' };
  return null;
}

let drag = null;
grid.addEventListener('mousedown', e => {
  if (e.button !== 0 || (editing && editor.contains(e.target))) return;
  e.preventDefault(); // keeps focus on the editor
  const edge = edgeAt(e);
  drag = edge
    ? { ...edge, x: e.clientX, y: e.clientY, from: size(edge.ax, edge.i), snap: snapshot() }
    : { x: e.clientX, y: e.clientY, sl: grid.scrollLeft, st: grid.scrollTop, moved: false, onCell: cells.contains(e.target) };
});

addEventListener('mousemove', e => {
  if (!drag) {
    grid.style.cursor = edgeAt(e)?.cursor ?? '';
    return;
  }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (drag.ax) {
    drag.ax.s[drag.i] = Math.max(MIN, Math.round(drag.from + (drag.ax === C ? dx : dy)));
    resize();
    placeEditor();
    render();
    return;
  }
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  drag.moved = true;
  grid.style.cursor = 'grabbing';
  grid.scrollLeft = drag.sl - dx;
  grid.scrollTop = drag.st - dy;
});

addEventListener('mouseup', e => {
  if (!drag) return;
  const d = drag;
  drag = null;
  grid.style.cursor = '';
  if (d.ax) {
    if (size(d.ax, d.i) !== d.from) record(d.snap), markDirty();
    return;
  }
  if (d.moved || !d.onCell) return;
  if (e.shiftKey) return select(...cellAt(e), true);
  select(...cellAt(e));
  copyCell();
});

grid.addEventListener('dblclick', e => {
  if (!cells.contains(e.target) || editing) return;
  select(...cellAt(e));
  editCurrent();
});

// ---- Context menu ----
grid.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (readOnly()) return; // every action but Copy changes the sheet; click already copies
  if (cells.contains(e.target) && !editing) {
    const [r, c] = cellAt(e);
    if (!intersects(sel, { r0: r, c0: c, r1: r, c1: c })) select(r, c); // right-click inside the selection keeps it
  }
  palette.hidden = true;
  menu.hidden = false;
  menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 4) + 'px';
  menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 4) + 'px';
});
menu.addEventListener('mousedown', e => e.preventDefault()); // keeps focus on the editor
menu.addEventListener('click', e => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act) return;
  menu.hidden = true;
  ACTIONS[act]();
});
document.addEventListener('mousedown', e => {
  if (!menu.contains(e.target)) menu.hidden = true;
  if (!palette.contains(e.target) && !$('fill').contains(e.target)) palette.hidden = true;
}, true);

let frame = 0;
grid.addEventListener('scroll', () => {
  menu.hidden = true;
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); });
});
addEventListener('resize', render);
// The toolbar wraps to a second row when the window is narrow: the grid and the list start below it.
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--bar', $('bar').offsetHeight + 'px');
  render();
}).observe($('bar'));

// ---- Quick guide: a dialog with one animated slide per feature ----
const guide = $('guide'), slides = [...guide.querySelectorAll('.slide')], dots = guide.querySelector('.dots');
let slide = 0;
slides.forEach((_, i) => {
  const d = document.createElement('button');
  d.type = 'button';
  d.setAttribute('aria-label', `Step ${i + 1}`);
  d.addEventListener('click', () => showSlide(i));
  dots.append(d);
});
function showSlide(i) {
  slide = Math.max(0, Math.min(slides.length - 1, i));
  slides.forEach((s, j) => s.hidden = j !== slide); // showing a slide restarts its animations
  [...dots.children].forEach((d, j) => d.classList.toggle('on', j === slide));
  $('guidePrev').disabled = slide === 0;
  $('guideNext').textContent = slide === slides.length - 1 ? 'Done' : 'Next';
  $('guideStep').textContent = `${slide + 1} of ${slides.length}`;
}
function openGuide() {
  if (editing) { commit(); reselect(); } // keeps an edit in progress
  menu.hidden = palette.hidden = true;
  showSlide(0);
  guide.showModal();
  fitDemos();
}
// The demos are drawn 342px wide; in a narrower window they shrink to fit instead of being cut off.
function fitDemos() {
  const w = slides[slide].clientWidth;
  if (w) guide.style.setProperty('--demo-zoom', Math.min(1, w / 342));
}
addEventListener('resize', () => { if (guide.open) fitDemos(); });
$('guidePrev').addEventListener('click', () => showSlide(slide - 1));
$('guideNext').addEventListener('click', () => slide === slides.length - 1 ? guide.close() : showSlide(slide + 1));
guide.addEventListener('keydown', e => {
  if (e.key === 'ArrowRight') showSlide(slide + 1);
  else if (e.key === 'ArrowLeft') showSlide(slide - 1);
});
guide.addEventListener('click', e => { if (e.target === guide) guide.close(); }); // click on the backdrop
guide.addEventListener('close', () => editor.focus({ preventScroll: true }));

// ---- Compact view: in a narrow window the grid becomes a read-only list of cards ----
// Column by column, so each column (a category, with its title on top) stays together.
const list = $('list');
function renderList() {
  const keys = Object.keys(data).map(k => k.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  list.replaceChildren(...keys.map(([r, c]) => {
    const k = key(r, c), el = document.createElement('div'), fill = fillStyle(fmt[k]?.bg);
    el.className = 'item';
    el.setAttribute('role', 'listitem');
    el.tabIndex = 0;
    el.dataset.key = k;
    el.innerHTML = data[k]; // already sanitized
    el.style.background = fill.bg;
    el.style.color = fill.color;
    return el;
  }));
  if (!keys.length) list.innerHTML = '<p class="empty">No messages yet. Widen the window to add some.</p>';
}
function applyLayout() {
  const compact = compactView.matches;
  document.documentElement.toggleAttribute('data-compact', compact);
  menu.hidden = palette.hidden = true;
  if (!compact) return reselect(); // the grid was hidden: lays it out again
  if (editing) reselect(); // keeps an edit in progress
  renderList();
}
compactView.addEventListener('change', applyLayout);
list.addEventListener('click', e => {
  const it = e.target.closest('.item');
  if (it) copyHtml(data[it.dataset.key], it);
});
list.addEventListener('keydown', e => {
  const it = e.target.closest('.item');
  if (!it) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    copyHtml(data[it.dataset.key], it);
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    (e.key === 'ArrowDown' ? it.nextElementSibling : it.previousElementSibling)?.focus();
  }
});

// ---- Theme: follows the system until you pick one, then remembers it ----
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('theme', theme);
}
document.documentElement.dataset.theme = localStorage.getItem('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

// ---- Start: load data.js (set by its <script> tag), checking everything in it ----
{
  const saved = window.GRID_DATA || {};
  const isCell = k => /^\d+,\d+$/.test(k);
  for (const [k, v] of Object.entries(saved.cells || {})) if (isCell(k)) data[k] = sanitize(String(v));
  for (const [k, v] of Object.entries(saved.fmt || {})) {
    const f = cleanFmt(v);
    if (isCell(k) && Object.keys(f).length) fmt[k] = f;
  }
  for (const [ax, from] of [[sizes.rows, saved.sizes?.rows], [sizes.cols, saved.sizes?.cols]])
    for (const [k, v] of Object.entries(from || {})) if (/^\d+$/.test(k) && Number(v) >= MIN) ax[k] = Number(v);
  const isIndex = n => Number.isInteger(n) && n >= 0;
  for (const m of Array.isArray(saved.merges) ? saved.merges : []) {
    const clean = { r0: m?.r0, c0: m?.c0, r1: m?.r1, c1: m?.c1 };
    if (Object.values(clean).every(isIndex) && clean.r1 >= clean.r0 && clean.c1 >= clean.c0 && !merges.some(x => intersects(x, clean)))
      merges.push(clean);
  }
  rebuildCover();
  for (const k of [...Object.keys(data), ...Object.keys(fmt)]) {
    const [r, c] = k.split(',').map(Number);
    nRows = Math.max(nRows, r + 50);
    nCols = Math.max(nCols, c + 10);
  }
  saveState('clean');
  // Use by default once there are messages to use; Edit on a first run, to write them.
  setMode(localStorage.getItem('mode') || (Object.keys(data).length ? 'use' : 'edit'), false);
  resize();
  select(0, 0);
  if (compactView.matches) applyLayout();
}
