/* ===========================================================
   静阅 · 主控制器
   =========================================================== */
(function () {
  'use strict';

  /* ---------------- 工具 ---------------- */

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function uid() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }

  function formatDate(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    var now = new Date();
    var pad = function (x) { return x < 10 ? '0' + x : x; };
    if (d.toDateString() === now.toDateString()) return '今天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    var y = new Date(now.getTime() - 86400000);
    if (d.toDateString() === y.toDateString()) return '昨天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function cleanTitle(name) {
    return String(name).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || '未命名';
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2200);
  }

  function debounce(fn, wait) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /* ---------------- IndexedDB ---------------- */

  var DB = {
    db: null,
    open: function () {
      var self = this;
      return new Promise(function (resolve, reject) {
        var req = indexedDB.open('jingyue', 3);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('fonts')) db.createObjectStore('fonts', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('bookmarks')) {
            var bs = db.createObjectStore('bookmarks', { keyPath: 'id' });
            bs.createIndex('bookId', 'bookId', { unique: false });
          }
        };
        req.onsuccess = function (e) { self.db = e.target.result; resolve(self.db); };
        req.onerror = function (e) { reject(e.target.error || new Error('数据库打开失败')); };
      });
    },
    _store: function (name, mode) {
      return this.db.transaction(name, mode || 'readonly').objectStore(name);
    },
    get: function (store, key) {
      var self = this;
      return new Promise(function (resolve, reject) {
        var r = self._store(store).get(key);
        r.onsuccess = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error); };
      });
    },
    all: function (store) {
      var self = this;
      return new Promise(function (resolve, reject) {
        var r = self._store(store).getAll();
        r.onsuccess = function () { resolve(r.result || []); };
        r.onerror = function () { reject(r.error); };
      });
    },
    put: function (store, val) {
      var self = this;
      return new Promise(function (resolve, reject) {
        var r = self._store(store, 'readwrite').put(val);
        r.onsuccess = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error); };
      });
    },
    del: function (store, key) {
      var self = this;
      return new Promise(function (resolve, reject) {
        var r = self._store(store, 'readwrite').delete(key);
        r.onsuccess = function () { resolve(); };
        r.onerror = function () { reject(r.error); };
      });
    },
    byIndex: function (store, index, value) {
      var self = this;
      return new Promise(function (resolve, reject) {
        var r = self._store(store).index(index).getAll(value);
        r.onsuccess = function () { resolve(r.result || []); };
        r.onerror = function () { reject(r.error); };
      });
    }
  };

  /* ---------------- 设置 ---------------- */

  var FONTS = {
    system: '-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif',
    serif: '"Songti SC","SimSun","Source Han Serif SC",Georgia,serif',
    kai: '"Kaiti SC","STKaiti","KaiTi","Songti SC",serif'
  };

  var DEFAULT_SETTINGS = {
    theme: 'paper',
    fontSize: 18,
    lineHeight: 1.85,
    fontFamily: 'system',
    margin: 22,
    pageTurn: 'page',
    pdfInvert: true
  };

  var settings = Object.assign({}, DEFAULT_SETTINGS);

  /* ---------------- 自定义字体 ---------------- */

  var FONT_EXT = ['ttf', 'otf', 'woff', 'woff2', 'ttc'];
  var MAX_FONT_SIZE = 48 * 1024 * 1024;

  function resolveFontStack() {
    var f = String(settings.fontFamily || 'system');
    if (f.indexOf('custom:') === 0) {
      var id = f.slice(7);
      var rec = State.fonts.filter(function (x) { return x.id === id; })[0];
      if (rec) return '"' + rec.family + '",' + FONTS.system;
      return FONTS.system;
    }
    return FONTS[f] || FONTS.system;
  }

  async function registerFontFace(rec) {
    if (rec._ok) return true;
    if (!('FontFace' in window) || !document.fonts) return false;
    var url = '';
    try {
      url = URL.createObjectURL(rec.blob);
      var face = new FontFace(rec.family, 'url("' + url + '")');
      await face.load();
      document.fonts.add(face);
      rec._url = url;
      rec._ok = true;
      return true;
    } catch (e) {
      try {
        var buf = await rec.blob.arrayBuffer();
        var face2 = new FontFace(rec.family, buf);
        await face2.load();
        document.fonts.add(face2);
        rec._ok = true;
        return true;
      } catch (e2) {
        if (url) { try { URL.revokeObjectURL(url); } catch (e3) {} }
        rec._ok = false;
        return false;
      }
    }
  }

  async function loadCustomFonts() {
    var list = [];
    try { list = await DB.all('fonts'); } catch (e) { list = []; }
    list.sort(function (a, b) { return (a.addedAt || 0) - (b.addedAt || 0); });
    State.fonts = [];
    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!rec.family) rec.family = 'JYFont' + String(rec.id).replace(/[^a-zA-Z0-9]/g, '');
      var ok = await registerFontFace(rec);
      if (ok) State.fonts.push(rec);
    }
  }

  async function importFonts(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    var box = $('#import-toast');
    var fill = $('#import-bar-fill');
    var text = $('#import-text');
    box.classList.remove('hidden');
    fill.style.width = '0%';

    var added = 0, failed = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var ext = (f.name.split('.').pop() || '').toLowerCase();
      text.textContent = '正在载入字体 ' + (i + 1) + '/' + files.length + ' · ' + f.name;
      fill.style.width = Math.round((i / files.length) * 100) + '%';
      await new Promise(function (r) { setTimeout(r, 16); });

      if (FONT_EXT.indexOf(ext) < 0) { failed.push(f.name + '：不是字体文件'); continue; }
      if (f.size > MAX_FONT_SIZE) { failed.push(f.name + '：超过 48MB'); continue; }
      var nm = cleanTitle(f.name).slice(0, 40);
      var dup = State.fonts.some(function (x) { return x.name === nm && x.size === f.size; });
      if (dup) { failed.push(f.name + '：已导入过'); continue; }

      var id = uid();
      var rec = {
        id: id,
        name: nm,
        family: 'JYFont' + id.replace(/[^a-zA-Z0-9]/g, ''),
        size: f.size,
        addedAt: Date.now(),
        blob: f.slice(0, f.size)
      };
      var ok = await registerFontFace(rec);
      if (!ok) { failed.push(f.name + '：字体文件无法识别'); continue; }
      try {
        await DB.put('fonts', {
          id: rec.id, name: rec.name, family: rec.family,
          size: rec.size, addedAt: rec.addedAt, blob: rec.blob
        });
      } catch (e) { failed.push(f.name + '：保存失败'); continue; }
      State.fonts.push(rec);
      added++;
      fill.style.width = Math.round(((i + 1) / files.length) * 100) + '%';
    }
    setTimeout(function () { box.classList.add('hidden'); }, 400);

    if (added) {
      var last = State.fonts[State.fonts.length - 1];
      settings.fontFamily = 'custom:' + last.id;
      saveSettings();
      applySettings();
      toast('已导入「' + last.name + '」并切换为该字体' + (failed.length ? '，' + failed.length + ' 个失败' : ''));
    } else {
      toast(failed[0] || '没有可导入的字体', 2800);
    }

    if (State.currentSheet) {
      var sc = $('#sheet-body').scrollTop;
      openSettings();
      var nb = $('#sheet-body');
      if (nb) nb.scrollTop = sc;
    }
    updateStorageInfo();
  }

  async function deleteFont(id) {
    var rec = State.fonts.filter(function (x) { return x.id === id; })[0];
    if (!rec) return;
    try { await DB.del('fonts', id); } catch (e) {}
    if (rec._url) { try { URL.revokeObjectURL(rec._url); } catch (e) {} }
    State.fonts = State.fonts.filter(function (x) { return x.id !== id; });
    if (settings.fontFamily === 'custom:' + id) {
      settings.fontFamily = 'system';
      saveSettings();
      applySettings();
    }
    toast('已删除字体「' + rec.name + '」');
    openFontManager();
  }

  function openFontManager() {
    var html = sheetHeader('自定义字体', State.fonts.length ? State.fonts.length + ' 个' : '');
    if (!State.fonts.length) {
      html += '<div class="sheet-empty">还没有导入字体。<br>支持 .ttf / .otf / .woff / .woff2 文件，<br>可以从「文件」App 或网盘中选取。</div>';
    } else {
      html += '<div class="sheet-list">';
      State.fonts.forEach(function (f) {
        var active = settings.fontFamily === 'custom:' + f.id;
        html += '<div class="sheet-item' + (active ? ' active' : '') + '">' +
          '<span class="si-main"><span class="si-title" style="font-family:\'' + f.family + '\',serif">' +
          escapeHtml(f.name) + '</span>' +
          '<span class="si-sub">' + formatBytes(f.size) + ' · ' + formatDate(f.addedAt) + '</span></span>' +
          '<button class="si-del" data-del-font="' + f.id + '">删除</button>' +
          '</div>';
      });
      html += '</div>';
    }
    html += '<div class="sheet-actions"><button class="primary-btn" data-add-font="1">导入字体文件</button></div>';

    openSheet(html, function (body) {
      body.addEventListener('click', function (ev) {
        var del = ev.target.closest('[data-del-font]');
        if (del) { deleteFont(del.dataset.delFont); return; }
        if (ev.target.closest('[data-add-font]')) {
          closeSheet();
          setTimeout(function () { $('#font-input').click(); }, 260);
        }
      });
    });
  }

  function loadSettings() {
    try {
      var raw = localStorage.getItem('jingyue.settings');
      if (raw) settings = Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw));
    } catch (e) {}
  }

  function saveSettings() {
    try { localStorage.setItem('jingyue.settings', JSON.stringify(settings)); } catch (e) {}
  }

  function applySettings() {
    var root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    var s = root.style;
    s.setProperty('--read-size', settings.fontSize + 'px');
    s.setProperty('--read-leading', String(settings.lineHeight));
    s.setProperty('--read-margin', settings.margin + 'px');
    s.setProperty('--read-font', resolveFontStack());
    document.body.classList.toggle('pdf-invert', settings.theme === 'dark' && settings.pdfInvert);

    var colors = { paper: '#f6f2ea', sepia: '#efe4cf', green: '#dfe7d6', dark: '#0f0e0d' };
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', colors[settings.theme] || '#f6f2ea');
    var statusMeta = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (statusMeta) statusMeta.setAttribute('content', settings.theme === 'dark' ? 'black' : 'default');

    keepReadingAnchor();
  }

  // 字号/行距/边距变化后重新对齐阅读位置，避免"跳行"
  function keepReadingAnchor() {
    var r = State.reader;
    if (!r) return;
    var surface = $('#reader-surface');
    if (r.format === 'pdf') {
      if (r._relayout) r._relayout();
      return;
    }
    var ratio = r._currentRatio ? r._currentRatio() : 0;
    requestAnimationFrame(function () {
      var max = surface.scrollHeight - surface.clientHeight;
      surface.scrollTop = max > 0 ? max * ratio : 0;
    });
  }

  /* ---------------- 状态 ---------------- */

  var State = {
    books: [],
    coverUrls: new Map(),
    fonts: [],
    query: '',
    reader: null,
    readerBook: null,
    toc: [],
    currentSheet: null,
    sheetCloser: null,
    historyPushed: false
  };

  var THEMES = [
    { key: 'paper', label: '纸白' },
    { key: 'sepia', label: '米黄' },
    { key: 'green', label: '护眼' },
    { key: 'dark', label: '夜间' }
  ];

  /* ---------------- 初始化 ---------------- */

  function showFatal(title, desc) {
    var lib = document.getElementById('view-library');
    if (!lib) return;
    lib.innerHTML = '<div style="padding:calc(var(--safe-t) + 96px) 30px 30px;text-align:center">' +
      '<h3 style="margin:0 0 12px;font-size:16px">' + title + '</h3>' +
      '<p style="margin:0;color:var(--ink-2);font-size:13px;line-height:1.95">' + desc + '</p></div>';
  }

  async function init() {
    loadSettings();
    applySettings();
    try {
      await DB.open();
    } catch (e) {
      showFatal('本地存储不可用', '当前环境禁止网页保存数据（IndexedDB 打开失败）。<br>请改用 Safari 打开，或在系统设置里检查是否限制了网站数据。');
      return;
    }
    await loadCustomFonts();
    applySettings();
    await renderLibrary();
    bindEvents();
    registerSW();
    showInstallHint();
    updateStorageInfo();

    if (navigator.storage && navigator.storage.persist) {
      try { navigator.storage.persist(); } catch (e) {}
    }
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  function showInstallHint() {
    if (window.__JY_NATIVE__) return;
    var standalone = window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (standalone) return;
    if (localStorage.getItem('jingyue.hintShown')) return;
    var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    if (!isIOS) return;
    setTimeout(function () {
      toast('点底部「分享」→「添加到主屏幕」，可全屏离线使用', 5200);
      localStorage.setItem('jingyue.hintShown', '1');
    }, 2600);
  }

  async function updateStorageInfo() {
    if (!navigator.storage || !navigator.storage.estimate) return;
    try {
      var est = await navigator.storage.estimate();
      var used = est.usage || 0;
      $('#storage-info').textContent = '已占用 ' + formatBytes(used) + ' · 仅存本机';
    } catch (e) {}
  }

  /* ---------------- 书架渲染 ---------------- */

  async function renderLibrary() {
    var books = await DB.all('books');
    books.sort(function (a, b) {
      return (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0);
    });
    State.books = books;

    var q = State.query.trim().toLowerCase();
    var list = q ? books.filter(function (b) {
      return (b.title || '').toLowerCase().indexOf(q) >= 0 ||
        (b.author || '').toLowerCase().indexOf(q) >= 0;
    }) : books;

    $('#lib-count').textContent = books.length ? books.length + ' 本' : '';
    $('#empty-state').classList.toggle('hidden', books.length > 0);

    // 继续阅读
    var cont = books.find(function (b) {
      return b.percent > 0.001 && b.percent < 0.995 && b.lastReadAt;
    });
    var wrap = $('#continue-wrap');
    if (cont && !q) {
      wrap.classList.remove('hidden');
      wrap.innerHTML = continueCardHTML(cont);
    } else {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
    }

    var grid = $('#book-grid');
    grid.innerHTML = list.map(bookCardHTML).join('');

    if (!list.length && books.length && q) {
      grid.innerHTML = '<div class="sheet-empty" style="grid-column:1/-1">没有找到匹配的书</div>';
    }

    $$('.book-card', grid).forEach(function (card) {
      var id = card.dataset.id;
      card.addEventListener('click', function (ev) {
        if (ev.target.closest('.book-more')) return;
        openBook(id);
      });
      var more = $('.book-more', card);
      if (more) more.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openBookActions(id);
      });
    });

    var cc = $('.continue-card', wrap);
    if (cc) cc.addEventListener('click', function () { openBook(cc.dataset.id); });
  }

  function coverHTML(book) {
    if (book.cover && book.cover.size) {
      var url = State.coverUrls.get(book.id);
      if (!url) {
        url = URL.createObjectURL(book.cover);
        State.coverUrls.set(book.id, url);
      }
      return '<img src="' + url + '" alt="" loading="lazy">';
    }
    var h = 0;
    var t = book.title || '';
    for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) % 360;
    var c1 = 'hsl(' + h + ',26%,42%)';
    var c2 = 'hsl(' + ((h + 38) % 360) + ',30%,26%)';
    return '<div class="cover-fallback" style="--c1:' + c1 + ';--c2:' + c2 + '"><span>' +
      escapeHtml(t) + '</span></div>';
  }

  function progressBadge(book) {
    var pct = Math.round((book.percent || 0) * 100);
    if (!pct) return '';
    return '<div class="cover-progress"><i style="width:' + pct + '%"></i></div>';
  }

  function bookCardHTML(book) {
    var pct = Math.round((book.percent || 0) * 100);
    var meta = (book.author ? book.author + ' · ' : '') + (pct > 0 ? pct + '%' : formatBytes(book.size));
    return '<div class="book-card" data-id="' + book.id + '">' +
      '<div class="book-cover">' + coverHTML(book) +
      '<span class="cover-badge">' + book.format.toUpperCase() + '</span>' +
      progressBadge(book) +
      '<button class="book-more" aria-label="更多">⋯</button>' +
      '</div>' +
      '<div class="book-title">' + escapeHtml(book.title) + '</div>' +
      '<div class="book-meta">' + escapeHtml(meta) + '</div>' +
      '</div>';
  }

  function continueCardHTML(book) {
    var pct = Math.round((book.percent || 0) * 100);
    return '<div class="continue-card" data-id="' + book.id + '">' +
      '<div class="cc-cover">' + coverHTML(book) + '</div>' +
      '<div class="cc-body">' +
      '<div class="cc-label">继续阅读</div>' +
      '<div class="cc-title">' + escapeHtml(book.title) + '</div>' +
      '<div class="cc-sub">' + escapeHtml(book.progressTitle || '上次读到') + ' · ' + pct + '%</div>' +
      '<div class="cc-bar"><i style="width:' + pct + '%"></i></div>' +
      '</div>' +
      '<div class="cc-go"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>' +
      '</div>';
  }

  /* ---------------- 导入 ---------------- */

  var SUPPORTED = ['epub', 'txt', 'pdf'];
  var UNSUPPORTED_HINT = {
    mobi: 'Kindle MOBI 格式', azw: 'Kindle AZW 格式', azw3: 'Kindle AZW3 格式',
    fb2: 'FB2 格式', cbz: '漫画 CBZ', cbr: '漫画 CBR', docx: 'Word 文档'
  };

  var COPY_NOTE_KEY = 'jingyue.copyNoteOff';

  function showCopyNote() {
    var off = false;
    try { off = localStorage.getItem(COPY_NOTE_KEY) === '1'; } catch (e) {}
    var el = $('#copy-note');
    if (el && !off) el.classList.remove('hidden');
  }

  async function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;

    var box = $('#import-toast');
    var fill = $('#import-bar-fill');
    var text = $('#import-text');
    box.classList.remove('hidden');
    fill.style.width = '0%';

    var okCount = 0, dupCount = 0, errors = [];

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      text.textContent = '正在导入 ' + (i + 1) + '/' + files.length + ' · ' + f.name;
      fill.style.width = Math.round(((i) / files.length) * 100) + '%';
      await new Promise(function (r) { setTimeout(r, 16); });
      try {
        var r = await importOne(f);
        if (r === 'dup') dupCount++;
        else okCount++;
      } catch (err) {
        errors.push(f.name + '：' + (err && err.message ? err.message : '未知错误'));
      }
      fill.style.width = Math.round(((i + 1) / files.length) * 100) + '%';
    }

    setTimeout(function () { box.classList.add('hidden'); }, 420);
    await renderLibrary();
    updateStorageInfo();

    if (okCount) showCopyNote();

    var msgs = [];
    if (okCount) msgs.push('已导入 ' + okCount + ' 本');
    if (dupCount) msgs.push(dupCount + ' 本已存在');
    if (errors.length) msgs.push(errors.length + ' 个失败');
    toast(msgs.join('，') || '没有可导入的文件', 3200);

    if (errors.length) {
      console.warn('[导入失败]', errors);
      setTimeout(function () {
        openSheet(sheetHeader('导入报告') +
          '<div class="sheet-list">' + errors.map(function (e) {
            return '<div class="sheet-item"><div class="si-main"><div class="si-sub" style="white-space:normal">' +
              escapeHtml(e) + '</div></div></div>';
          }).join('') + '</div>');
      }, 900);
    }
  }

  async function importOne(file) {
    var name = file.name || '未命名';
    var ext = (name.split('.').pop() || '').toLowerCase();
    if (SUPPORTED.indexOf(ext) < 0) {
      if (UNSUPPORTED_HINT[ext]) {
        throw new Error('暂不支持 ' + UNSUPPORTED_HINT[ext] + '，请先转换为 EPUB 或 TXT');
      }
      throw new Error('不支持的文件类型 .' + ext);
    }

    var exists = State.books.some(function (b) {
      return b.fileName === name && b.size === file.size;
    });
    if (exists) return 'dup';

    var blob = file.slice(0, file.size, file.type || '');
    var rec = {
      id: uid(),
      title: cleanTitle(name),
      author: '',
      format: ext,
      size: file.size,
      fileName: name,
      addedAt: Date.now(),
      lastReadAt: 0,
      percent: 0,
      progress: null,
      progressTitle: '',
      chapters: 0,
      cover: null
    };

    if (ext === 'epub') {
      var meta = await epubParseMeta(blob);
      if (meta.title) rec.title = meta.title;
      rec.author = meta.author || '';
      rec.chapters = meta.chapterCount || 0;
      rec.cover = meta.cover || null;
    } else if (ext === 'txt') {
      var buf = await blob.arrayBuffer();
      var text = txtDecode(buf).replace(/\r\n?/g, '\n');
      rec.chapters = txtSplitChapters(text).length;
      var head = text.slice(0, 400).split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      if (head.length && head[0].length <= 40 && /《.+》|著|作者/.test(head[0])) {
        var m = /《([^》]+)》/.exec(head[0]);
        if (m) rec.title = m[1];
      }
    } else if (ext === 'pdf') {
      var pm = await pdfParseMeta(blob);
      if (pm.title && pm.title.length < 120) rec.title = pm.title;
      rec.chapters = pm.pages;
      rec.cover = pm.cover || null;
    }

    await DB.put('books', rec);
    await DB.put('files', { id: rec.id, blob: blob });
    State.books.push(rec);
    return rec;
  }

  /* ---------------- 打开 / 关闭书 ---------------- */

  function switchView(name) {
    $$('.view').forEach(function (v) {
      v.classList.toggle('is-active', v.id === 'view-' + name);
    });
  }

  function showLoading(msg) {
    var el = $('#reader-loading');
    $('#reader-loading-text').textContent = msg || '正在打开…';
    el.classList.remove('hidden');
  }
  function hideLoading() {
    $('#reader-loading').classList.add('hidden');
  }

  async function openBook(id) {
    if (State.reader) await closeBook(false);
    var book = await DB.get('books', id);
    if (!book) { toast('这本书已不存在'); return; }
    var fileRec = await DB.get('files', id);
    if (!fileRec || !fileRec.blob) { toast('书籍文件缺失，请重新导入'); return; }

    var surface = $('#reader-surface');
    var content = $('#reader-content');
    content.className = 'reader-content with-top-pad';
    content.innerHTML = '';
    surface.scrollTop = 0;

    switchView('reader');
    showLoading('正在打开《' + book.title + '》…');
    $('#reader-book-title').textContent = book.title;
    $('#reader-chapter-title').textContent = '';
    $('#reader-percent').textContent = '0%';
    $('#reader-pageinfo').textContent = '';
    $('#progress-slider').value = 0;

    var opts = { book: book, blob: fileRec.blob, surface: surface, content: content };
    var reader = null;

    try {
      if (book.format === 'epub') reader = new EpubReader(opts);
      else if (book.format === 'txt') reader = new TxtReader(opts);
      else if (book.format === 'pdf') reader = new PdfReader(opts);
      else throw new Error('未知格式');

      State.reader = reader;
      State.readerBook = book;

      reader.onPos = function (pos, r) { onReaderPos(pos, r); };
      reader.onChapter = function (idx, title) {
        $('#reader-chapter-title').textContent = title || '';
      };
      reader.onReady = function () { hideLoading(); };

      await reader.load();

      if (book.format === 'pdf') {
        showLoading('正在生成目录…');
        State.toc = await reader.loadToc();
      } else {
        State.toc = reader.toc || [];
      }

      setChromeVisible(false);
      await reader.restore(book.progress);
      hideLoading();
      updateChrome(reader);
      pushReaderHistory();
    } catch (err) {
      hideLoading();
      console.error(err);
      toast('打开失败：' + (err && err.message ? err.message : '未知错误'), 3200);
      setTimeout(function () { switchView('library'); }, 600);
    }
  }

  var saveTimer = null;
  function onReaderPos() {
    updateChrome(State.reader);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { persistProgress(); }, 1200);
  }

  async function persistProgress() {
    if (!State.reader || !State.readerBook) return;
    var pos = State.reader.getPos();
    var pct = State.reader.progress();
    var book = State.readerBook;
    book.progress = pos;
    book.percent = pct;
    book.progressTitle = State.reader.chapterTitle();
    book.lastReadAt = Date.now();
    try { await DB.put('books', book); } catch (e) {}
  }

  async function closeBook(goLibrary) {
    if (!State.reader) {
      if (goLibrary !== false) switchView('library');
      return;
    }
    if (saveTimer) clearTimeout(saveTimer);
    await persistProgress();
    try { State.reader.destroy(); } catch (e) {}
    State.reader = null;
    State.readerBook = null;
    State.toc = [];
    if (goLibrary !== false) {
      switchView('library');
      await renderLibrary();
    }
  }

  function updateChrome(reader) {
    if (!reader) return;
    var pct = reader.progress();
    $('#reader-percent').textContent = Math.round(pct * 100) + '%';
    $('#reader-pageinfo').textContent = reader.pageInfo();
    $('#progress-slider').value = Math.round(pct * 1000);
    var t = reader.chapterTitle();
    if (t) $('#reader-chapter-title').textContent = t;
  }

  /* ---------------- 顶栏 / 底栏 ---------------- */

  function setChromeVisible(v) {
    $('#reader-chrome').classList.toggle('visible', !!v);
  }
  function isChromeVisible() {
    return $('#reader-chrome').classList.contains('visible');
  }

  function pushReaderHistory() {
    try {
      history.pushState({ reader: true }, '');
      State.historyPushed = true;
    } catch (e) {}
  }

  function goBackToLibrary() {
    if (State.historyPushed) {
      State.historyPushed = false;
      try { history.back(); return; } catch (e) {}
    }
    closeBook(true);
  }

  /* ---------------- 面板 ---------------- */

  function sheetHeader(title, meta) {
    return '<div class="sheet-head"><h3>' + escapeHtml(title) + '</h3>' +
      (meta ? '<span class="meta">' + escapeHtml(meta) + '</span>' : '') + '</div>';
  }

  function openSheet(html, onMount) {
    var sheet = $('#sheet');
    var mask = $('#sheet-mask');
    $('#sheet-body').innerHTML = html;
    sheet.classList.remove('hidden');
    mask.classList.remove('hidden');
    // 强制回流后再加 show，触发过渡
    void sheet.offsetHeight;
    sheet.classList.add('show');
    mask.classList.add('show');
    State.currentSheet = sheet;
    if (onMount) onMount($('#sheet-body'));
  }

  function closeSheet() {
    var sheet = $('#sheet');
    var mask = $('#sheet-mask');
    sheet.classList.remove('show');
    mask.classList.remove('show');
    setTimeout(function () {
      if (!sheet.classList.contains('show')) {
        sheet.classList.add('hidden');
        mask.classList.add('hidden');
      }
    }, 300);
    State.currentSheet = null;
  }

  /* --- 目录 --- */
  function openToc() {
    var reader = State.reader;
    if (!reader) return;
    var toc = State.toc || [];
    var cur = reader.chapter;

    if (!toc.length) {
      openSheet(sheetHeader('目录') +
        '<div class="sheet-empty">这本书没有可用的目录。<br>可以用底部的进度条或翻页浏览。</div>');
      return;
    }

    var html = sheetHeader('目录', '共 ' + toc.length + ' 项') + '<div class="sheet-list">';
    toc.forEach(function (item, i) {
      var active = item.chapter === cur ? ' active' : '';
      var indent = item.level ? 'padding-left:' + (12 + item.level * 14) + 'px' : '';
      html += '<button class="sheet-item' + active + '" data-jump="' + item.chapter + '" style="' + indent + '">' +
        '<span class="si-idx">' + (item.chapter + 1) + '</span>' +
        '<span class="si-main"><span class="si-title">' + escapeHtml(item.title) + '</span></span>' +
        '</button>';
    });
    html += '</div>';

    openSheet(html, function (body) {
      var act = $('.sheet-item.active', body);
      if (act) act.scrollIntoView({ block: 'center' });
      body.addEventListener('click', function (ev) {
        var btn = ev.target.closest('[data-jump]');
        if (!btn) return;
        var idx = Number(btn.dataset.jump);
        closeSheet();
        reader.goChapter(idx, 0);
        updateChrome(reader);
      });
    });
  }

  /* --- 书签 --- */
  async function openBookmarks() {
    var book = State.readerBook, reader = State.reader;
    if (!book || !reader) return;
    var list = await DB.byIndex('bookmarks', 'bookId', book.id);
    list.sort(function (a, b) { return b.createdAt - a.createdAt; });

    var html = sheetHeader('书签', list.length ? list.length + ' 条' : '');
    html += '<div class="sheet-list">';

    if (book.progress) {
      html += '<button class="sheet-item" data-jump-auto="1">' +
        '<span class="si-idx">⏱</span><span class="si-main">' +
        '<span class="si-title">上次读到</span>' +
        '<span class="si-sub">' + escapeHtml(book.progressTitle || '') + '</span></span></button>';
    }

    if (!list.length) {
      html += '<div class="sheet-empty">还没有手动书签。<br>阅读时点右上角的书签图标即可添加。</div>';
    } else {
      list.forEach(function (bm) {
        html += '<button class="sheet-item" data-jump-ch="' + bm.chapter + '" data-jump-ratio="' + (bm.ratio || 0) + '">' +
          '<span class="si-idx">' + Math.round((bm.percent || 0) * 100) + '%</span>' +
          '<span class="si-main"><span class="si-title">' + escapeHtml(bm.title || '书签') + '</span>' +
          '<span class="si-sub">' + formatDate(bm.createdAt) + '</span></span>' +
          '<span class="si-del" data-del="' + bm.id + '" style="padding:6px 8px;opacity:.5;font-size:17px">×</span>' +
          '</button>';
      });
    }
    html += '</div>';

    openSheet(html, function (body) {
      body.addEventListener('click', async function (ev) {
        var del = ev.target.closest('[data-del]');
        if (del) {
          ev.stopPropagation();
          await DB.del('bookmarks', del.dataset.del);
          toast('已删除书签');
          openBookmarks();
          return;
        }
        var auto = ev.target.closest('[data-jump-auto]');
        if (auto) {
          var p = book.progress;
          closeSheet();
          if (p) { reader.goChapter(p.chapter || p.page || 0, p.ratio || 0); updateChrome(reader); }
          return;
        }
        var btn = ev.target.closest('[data-jump-ch]');
        if (btn) {
          closeSheet();
          reader.goChapter(Number(btn.dataset.jumpCh), Number(btn.dataset.jumpRatio) || 0);
          updateChrome(reader);
        }
      });
    });
  }

  async function addBookmark() {
    var book = State.readerBook, reader = State.reader;
    if (!book || !reader) return;
    var pos = reader.getPos();
    var chapter = pos.chapter !== undefined ? pos.chapter : (pos.page || 0);
    var bm = {
      id: uid(),
      bookId: book.id,
      chapter: chapter,
      ratio: pos.ratio || 0,
      percent: reader.progress(),
      title: reader.chapterTitle(),
      createdAt: Date.now()
    };
    await DB.put('bookmarks', bm);
    toast('已添加书签 · ' + bm.title);
  }

  /* --- 搜索 --- */
  function openSearch() {
    var reader = State.reader;
    if (!reader) return;
    if (reader.format === 'pdf') {
      openSheet(sheetHeader('搜索') +
        '<div class="sheet-empty">PDF 为固定版式，暂不支持全文搜索。<br>可以用目录或进度条快速跳转。</div>');
      return;
    }

    var html = sheetHeader('搜索') +
      '<div class="search-input-wrap"><input id="book-search-input" type="search" placeholder="输入关键词，回车开始" autocomplete="off"></div>' +
      '<div class="search-status" id="search-status"></div>' +
      '<div class="search-results" id="search-results"></div>';

    openSheet(html, function (body) {
      var input = $('#book-search-input', body);
      var status = $('#search-status', body);
      var resultsEl = $('#search-results', body);
      var running = false;

      var run = async function () {
        var q = input.value.trim();
        if (!q || running) return;
        running = true;
        resultsEl.innerHTML = '';
        status.textContent = '正在搜索…';
        try {
          var res = await reader.search(q, function (done, total) {
            status.textContent = '正在搜索… ' + done + '/' + total + ' 章';
          });
          running = false;
          if (!res.length) {
            status.textContent = '没有找到「' + q + '」';
            return;
          }
          status.textContent = '找到 ' + res.length + ' 处';
          resultsEl.innerHTML = res.map(function (r, i) {
            return '<button class="sr-item" data-idx="' + i + '">' +
              '<div class="sr-ch">' + escapeHtml(r.chapterTitle) + '</div>' +
              '<div class="sr-text">' + escapeHtml(r.before) + '<em>' + escapeHtml(r.match) + '</em>' + escapeHtml(r.after) + '</div>' +
              '</button>';
          }).join('');
          resultsEl.__results = res;
          resultsEl.__query = q;
        } catch (e) {
          running = false;
          status.textContent = '搜索出错：' + (e.message || '');
        }
      };

      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); run(); }
      });
      setTimeout(function () { input.focus(); }, 320);

      resultsEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest('[data-idx]');
        if (!btn) return;
        var res = resultsEl.__results[Number(btn.dataset.idx)];
        if (!res) return;
        closeSheet();
        reader.jumpToResult(res, resultsEl.__query);
        updateChrome(reader);
      });
    });
  }

  /* --- 排版设置 --- */
  function openSettings(focusTheme) {
    var html = sheetHeader('排版与主题');

    html += '<div class="set-group"><div class="set-label">主题</div><div class="chips">';
    THEMES.forEach(function (t) {
      html += '<button class="chip' + (settings.theme === t.key ? ' active' : '') + '" data-theme="' + t.key + '">' + t.label + '</button>';
    });
    html += '</div></div>';

    html += '<div class="set-group"><div class="set-label">字号</div>' +
      '<div class="stepper"><button data-size="-1">−</button><span class="val" id="size-val">' + settings.fontSize + ' px</span><button data-size="1">+</button></div>' +
      '</div>';

    html += '<div class="set-group"><div class="set-label">行距</div><div class="chips">';
    [['1.5', '紧凑'], ['1.7', '标准'], ['1.85', '宽松'], ['2.1', '很宽']].forEach(function (l) {
      html += '<button class="chip' + (String(settings.lineHeight) === l[0] ? ' active' : '') + '" data-lh="' + l[0] + '">' + l[1] + '</button>';
    });
    html += '</div></div>';

    html += '<div class="set-group"><div class="set-label">字体</div><div class="chips">';
    [['system', '系统黑体'], ['serif', '宋体'], ['kai', '楷体']].forEach(function (f) {
      html += '<button class="chip' + (settings.fontFamily === f[0] ? ' active' : '') + '" data-font="' + f[0] + '">' + f[1] + '</button>';
    });
    State.fonts.forEach(function (f) {
      var token = 'custom:' + f.id;
      html += '<button class="chip' + (settings.fontFamily === token ? ' active' : '') + '" data-font="' + token + '">' +
        escapeHtml(f.name) + '</button>';
    });
    html += '<button class="chip ghost" data-font-import="1">＋ 字体文件</button>';
    html += '</div>';
    if (State.fonts.length) {
      html += '<div class="font-manage"><button class="text-link" data-font-manage="1">管理自定义字体（' + State.fonts.length + '）</button></div>';
    }
    html += '</div>';

    html += '<div class="set-group"><div class="set-label">页边距</div><div class="chips">';
    [['14', '窄'], ['22', '中'], ['32', '宽']].forEach(function (m) {
      html += '<button class="chip' + (String(settings.margin) === m[0] ? ' active' : '') + '" data-margin="' + m[0] + '">' + m[1] + '</button>';
    });
    html += '</div></div>';

    html += '<div class="set-group"><div class="set-label">翻页方式</div><div class="chips">';
    [['page', '点击屏幕翻页'], ['scroll', '自由滚动']].forEach(function (p) {
      html += '<button class="chip' + (settings.pageTurn === p[0] ? ' active' : '') + '" data-turn="' + p[0] + '">' + p[1] + '</button>';
    });
    html += '</div></div>';

    html += '<div class="set-group">' +
      '<div class="switch-row"><div><div class="sr-label">PDF 夜间反色</div>' +
      '<div class="sr-desc">夜间模式下把白底转为深色</div></div>' +
      '<button class="switch' + (settings.pdfInvert ? ' on' : '') + '" data-toggle="pdfInvert"><i></i></button></div>' +
      '</div>';

    openSheet(html, function (body) {
      body.addEventListener('click', function (ev) {
        var el;
        if (ev.target.closest('[data-font-import]')) {
          $('#font-input').click();
          return;
        }
        if (ev.target.closest('[data-font-manage]')) {
          openFontManager();
          return;
        }
        if ((el = ev.target.closest('[data-theme]'))) { settings.theme = el.dataset.theme; }
        else if ((el = ev.target.closest('[data-lh]'))) { settings.lineHeight = Number(el.dataset.lh); }
        else if ((el = ev.target.closest('[data-font]'))) { settings.fontFamily = el.dataset.font; }
        else if ((el = ev.target.closest('[data-margin]'))) { settings.margin = Number(el.dataset.margin); }
        else if ((el = ev.target.closest('[data-turn]'))) { settings.pageTurn = el.dataset.turn; }
        else if ((el = ev.target.closest('[data-toggle]'))) {
          settings[el.dataset.toggle] = !settings[el.dataset.toggle];
          el.classList.toggle('on', settings[el.dataset.toggle]);
          saveSettings(); applySettings();
          return;
        }
        else if ((el = ev.target.closest('[data-size]'))) {
          settings.fontSize = Math.max(14, Math.min(30, settings.fontSize + Number(el.dataset.size)));
          var sv = $('#size-val', body);
          if (sv) sv.textContent = settings.fontSize + ' px';
          saveSettings(); applySettings();
          return;
        } else {
          return;
        }
        saveSettings();
        applySettings();
        // 刷新选中状态
        $$('.chip', body).forEach(function (c) {
          var on =
            (c.dataset.theme && c.dataset.theme === settings.theme) ||
            (c.dataset.lh && Number(c.dataset.lh) === settings.lineHeight) ||
            (c.dataset.font && c.dataset.font === settings.fontFamily) ||
            (c.dataset.margin && Number(c.dataset.margin) === settings.margin) ||
            (c.dataset.turn && c.dataset.turn === settings.pageTurn);
          c.classList.toggle('active', !!on);
        });
      });
    });
  }

  /* --- 书的操作 --- */
  async function openBookActions(id) {
    var book = await DB.get('books', id);
    if (!book) return;
    var bms = await DB.byIndex('bookmarks', 'bookId', id);

    var coverBytes = (book.cover && book.cover.size) ? book.cover.size : 0;
    var totalBytes = (book.size || 0) + coverBytes;

    function row(k, v) {
      return '<div class="info-row"><span class="ik">' + k + '</span><span class="iv">' + v + '</span></div>';
    }

    var html = sheetHeader(book.title);
    html += '<div class="info-card">';
    html += row('格式', book.format.toUpperCase());
    html += row('本体大小', formatBytes(book.size || 0));
    if (coverBytes) html += row('封面缓存', formatBytes(coverBytes));
    html += row('合计占用', formatBytes(totalBytes));
    if (book.author) html += row('作者', escapeHtml(book.author));
    if (book.chapters) html += row(book.format === 'pdf' ? '页数' : '章节', (book.format === 'pdf' ? book.chapters + ' 页' : book.chapters + ' 章'));
    html += row('阅读进度', Math.round((book.percent || 0) * 100) + '% · 书签 ' + bms.length + ' 条');
    html += row('文件名', escapeHtml(book.fileName || '—'));
    html += row('导入于', formatDate(book.addedAt));
    html += '</div>';

    html += '<div class="info-note"><b>原文件不受影响。</b>' +
      '删除这本书只会清掉应用内这份副本（' + formatBytes(totalBytes) + '），手机「文件」里的原文件仍在；' +
      '反过来，把原文件删掉也不影响这里继续阅读。</div>';

    html += '<div class="sheet-list">';
    html += '<button class="sheet-item" data-act="open"><span class="si-main"><span class="si-title">打开阅读</span></span></button>';
    html += '<button class="sheet-item" data-act="reset"><span class="si-main"><span class="si-title">从头开始读</span></span></button>';
    html += '<button class="sheet-item danger" data-act="delete"><span class="si-main"><span class="si-title">删除这本书</span><span class="si-sub">释放 ' + formatBytes(totalBytes) + ' · 不影响原文件</span></span></button>';
    html += '</div>';

    openSheet(html, function (body) {
      body.addEventListener('click', async function (ev) {
        var btn = ev.target.closest('[data-act]');
        if (!btn) return;
        var act = btn.dataset.act;
        if (act === 'open') {
          closeSheet();
          openBook(id);
        } else if (act === 'reset') {
          book.progress = null;
          book.percent = 0;
          book.progressTitle = '';
          await DB.put('books', book);
          closeSheet();
          toast('已重置，下次打开从头开始');
          renderLibrary();
        } else if (act === 'delete') {
          var ok = window.confirm('删除《' + book.title + '》？\n\n只会清除应用内副本（' + formatBytes(totalBytes) +
            '），手机「文件」里的原文件不会被删除。阅读进度和书签会一起清掉。');
          if (!ok) return;
          await DB.del('files', id);
          await DB.del('books', id);
          var list = await DB.byIndex('bookmarks', 'bookId', id);
          for (var i = 0; i < list.length; i++) await DB.del('bookmarks', list[i].id);
          var url = State.coverUrls.get(id);
          if (url) { URL.revokeObjectURL(url); State.coverUrls.delete(id); }
          closeSheet();
          toast('已删除 · 释放 ' + formatBytes(totalBytes));
          renderLibrary();
          updateStorageInfo();
        }
      });
    });
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindEvents() {
    // 导入
    var fileInput = $('#file-input');
    $('#btn-import').addEventListener('click', function () { fileInput.click(); });
    var emptyBtn = $('#btn-import-empty');
    if (emptyBtn) emptyBtn.addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function (e) {
      var files = e.target.files;
      handleFiles(files);
      e.target.value = '';
    });

    // 复制提示条
    var noteClose = $('#copy-note-close');
    if (noteClose) {
      noteClose.addEventListener('click', function () {
        $('#copy-note').classList.add('hidden');
        try { localStorage.setItem(COPY_NOTE_KEY, '1'); } catch (e) {}
      });
    }

    // 字体导入
    var fontInput = $('#font-input');
    if (fontInput) {
      fontInput.addEventListener('change', function (e) {
        importFonts(e.target.files);
        e.target.value = '';
      });
    }

    // 书架搜索
    $('#btn-lib-search').addEventListener('click', function () {
      var bar = $('#lib-search-bar');
      var show = bar.classList.contains('hidden');
      bar.classList.toggle('hidden', !show);
      if (show) setTimeout(function () { $('#lib-search-input').focus(); }, 60);
      else { State.query = ''; $('#lib-search-input').value = ''; renderLibrary(); }
    });
    $('#lib-search-input').addEventListener('input', debounce(function (e) {
      State.query = e.target.value;
      renderLibrary();
    }, 180));
    $('#lib-search-cancel').addEventListener('click', function () {
      $('#lib-search-bar').classList.add('hidden');
      $('#lib-search-input').value = '';
      State.query = '';
      renderLibrary();
    });

    // 阅读器返回
    $('#btn-back').addEventListener('click', function () {
      goBackToLibrary();
    });
    $('#btn-add-bookmark').addEventListener('click', addBookmark);

    // 工具栏
    $$('.tool').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var tool = btn.dataset.tool;
        if (tool === 'toc') openToc();
        else if (tool === 'bookmarks') openBookmarks();
        else if (tool === 'search') openSearch();
        else if (tool === 'settings') openSettings();
        else if (tool === 'theme') {
          var idx = THEMES.findIndex(function (t) { return t.key === settings.theme; });
          var next = THEMES[(idx + 1) % THEMES.length];
          settings.theme = next.key;
          saveSettings();
          applySettings();
          toast('主题：' + next.label, 1200);
        }
      });
    });

    // 进度条
    var slider = $('#progress-slider');
    var seeking = false;
    slider.addEventListener('pointerdown', function () { seeking = true; });
    slider.addEventListener('input', function () {
      if (!State.reader) return;
      $('#reader-percent').textContent = (Number(slider.value) / 10).toFixed(0) + '%';
    });
    var doSeek = function () {
      if (!State.reader) return;
      var pct = Number(slider.value) / 1000;
      var reader = State.reader;
      if (reader.format === 'pdf') {
        var page = Math.round(pct * (reader.total - 1));
        reader.goChapter(page, 0);
      } else {
        var total = reader.total || 1;
        var raw = pct * total;
        var ch = Math.min(total - 1, Math.floor(raw));
        reader.goChapter(ch, raw - ch);
      }
      updateChrome(reader);
      seeking = false;
    };
    slider.addEventListener('change', doSeek);

    // 点击区域
    var surface = $('#reader-surface');
    var tapStart = null;
    surface.addEventListener('pointerdown', function (e) {
      tapStart = { x: e.clientX, y: e.clientY, t: Date.now(), target: e.target };
    }, { passive: true });

    surface.addEventListener('pointerup', function (e) {
      if (!tapStart) return;
      var dx = Math.abs(e.clientX - tapStart.x);
      var dy = Math.abs(e.clientY - tapStart.y);
      var dt = Date.now() - tapStart.t;
      var startTarget = tapStart.target;
      tapStart = null;
      if (dx > 12 || dy > 12 || dt > 520) return;
      if (startTarget && startTarget.closest && startTarget.closest('button, a, input')) return;
      if (window.getSelection && String(window.getSelection()).trim().length) return;

      var reader = State.reader;
      if (!reader) return;

      var w = window.innerWidth;
      var x = e.clientX;

      if (!isChromeVisible()) {
        if (settings.pageTurn === 'page') {
          if (x < w * 0.28) { reader.prevPage(); updateChrome(reader); return; }
          if (x > w * 0.72) { reader.nextPage(); updateChrome(reader); return; }
        }
        setChromeVisible(true);
        updateChrome(reader);
        return;
      }

      if (settings.pageTurn === 'page' && (x < w * 0.28 || x > w * 0.72)) {
        if (x < w * 0.28) reader.prevPage(); else reader.nextPage();
        updateChrome(reader);
        return;
      }
      setChromeVisible(false);
    });

    // 面板关闭
    $('#sheet-mask').addEventListener('click', closeSheet);

    // 窗口尺寸变化（如旋转屏幕）
    window.addEventListener('resize', debounce(function () {
      if (State.reader) updateChrome(State.reader);
    }, 260));

    // 硬件返回键 / 侧滑手势
    window.addEventListener('popstate', function () {
      State.historyPushed = false;
      if (State.currentSheet) { closeSheet(); return; }
      if (State.reader) { closeBook(true); }
    });

    // 切到后台时保存
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && State.reader) persistProgress();
    });
    window.addEventListener('pagehide', function () {
      if (State.reader) persistProgress();
    });

    // 拖拽导入（桌面调试用）
    ['dragover', 'drop'].forEach(function (t) {
      document.addEventListener(t, function (e) {
        e.preventDefault();
        if (t === 'drop' && e.dataTransfer && e.dataTransfer.files) handleFiles(e.dataTransfer.files);
      });
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    init().catch(function (e) {
      console.error(e);
      toast('初始化失败：' + (e.message || ''));
    });
  });

  // 调试入口
  window.__jingyue = {
    State: State, DB: DB, openBook: openBook, handleFiles: handleFiles,
    importFonts: importFonts, openSettings: openSettings, settings: settings,
    openBookActions: openBookActions
  };

})();
