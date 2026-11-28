/* ===========================================================
   EPUB 阅读引擎
   - 解析 container.xml → OPF → spine / manifest / metadata / 目录
   - 章节渲染时重写内嵌资源为 blob URL，剥离外部样式与脚本
   =========================================================== */
(function (global) {
  'use strict';

  var XHTML_NS = 'http://www.w3.org/1999/xhtml';
  var XLINK_NS = 'http://www.w3.org/1999/xlink';

  /* ---------------- 工具 ---------------- */

  function dirOf(path) {
    var i = path.lastIndexOf('/');
    return i < 0 ? '' : path.slice(0, i);
  }

  function resolvePath(baseDir, rel) {
    if (!rel) return '';
    rel = String(rel).split('#')[0].split('?')[0];
    try { rel = decodeURIComponent(rel); } catch (e) {}
    if (/^[a-z]+:\/\//i.test(rel) || rel.startsWith('data:')) return null;
    if (rel.startsWith('/')) return zipNormPath(rel);
    var parts = baseDir ? baseDir.split('/') : [];
    var segs = rel.split('/');
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (!s || s === '.') continue;
      if (s === '..') parts.pop();
      else parts.push(s);
    }
    return parts.join('/');
  }

  function parseMarkup(text, mime) {
    var doc = null;
    try {
      doc = new DOMParser().parseFromString(text, mime || 'application/xhtml+xml');
      if (doc && doc.getElementsByTagName('parsererror').length) doc = null;
    } catch (e) { doc = null; }
    if (!doc) {
      try { doc = new DOMParser().parseFromString(text, 'text/html'); } catch (e2) { doc = null; }
    }
    return doc;
  }

  function firstByLocalName(root, name) {
    var list = root.getElementsByTagName('*');
    for (var i = 0; i < list.length; i++) {
      if (list[i].localName === name) return list[i];
    }
    return null;
  }

  function textOf(el) {
    return el ? (el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function filesIn(root, name) {
    var out = [];
    var list = root.getElementsByTagName('*');
    for (var i = 0; i < list.length; i++) {
      if (!name || list[i].localName === name) out.push(list[i]);
    }
    return out;
  }

  function attr(el, name) {
    if (!el) return null;
    var v = el.getAttribute(name);
    if (v != null) return v;
    var ln = name.indexOf(':') >= 0 ? name.split(':').pop() : name;
    v = el.getAttributeNS(XLINK_NS, ln);
    return v;
  }

  function normalizeSpace(s) {
    return String(s).replace(/\s+/g, ' ').trim();
  }

  /* ---------------- 静态解析（导入时用） ---------------- */

  async function parseMeta(blob) {
    var zip = await ZipArchive.open(blob);
    var book = await loadPackage(zip);
    var cover = null;
    if (book.coverPath) {
      try { cover = await zip.getBlob(book.coverPath); } catch (e) { cover = null; }
    }
    return {
      title: book.title,
      author: book.author,
      cover: cover,
      chapterCount: book.spine.length,
      language: book.language
    };
  }

  async function loadPackage(zip) {
    // DRM 检测：字体混淆也用 encryption.xml，但算法不同，需要区分
    var encTxt = await zip.getText('META-INF/encryption.xml');
    if (encTxt) {
      var fontObf = /idpf\.org\/2008\/embedding|ns\.adobe\.com\/pdf\/enc#RC/;
      var algs = encTxt.match(/Algorithm="([^"]+)"/g) || [];
      var drm = false;
      for (var ai2 = 0; ai2 < algs.length; ai2++) {
        if (!fontObf.test(algs[ai2])) { drm = true; break; }
      }
      if (drm) throw new Error('这本书带有 DRM 版权保护，无法打开');
    }

    var containerTxt = await zip.getText('META-INF/container.xml');
    if (!containerTxt) throw new Error('缺少 META-INF/container.xml，不是标准 EPUB');

    var cdoc = parseMarkup(containerTxt, 'application/xml');
    var rootfile = null;
    if (cdoc) {
      var rfs = filesIn(cdoc, 'rootfile');
      rootfile = rfs[0] || null;
    }
    var opfPath = rootfile ? (rootfile.getAttribute('full-path') || '') : '';
    if (!opfPath) throw new Error('无法定位 OPF 文件');
    try { opfPath = decodeURIComponent(opfPath); } catch (e) {}
    opfPath = zipNormPath(opfPath);

    var opfTxt = await zip.getText(opfPath);
    if (!opfTxt) throw new Error('无法读取 OPF 文件');
    var opf = parseMarkup(opfTxt, 'application/xml');
    if (!opf) throw new Error('OPF 文件解析失败');

    var baseDir = dirOf(opfPath);
    var opfDir = baseDir;

    /* --- metadata --- */
    var titleEl = filesIn(opf, 'title')[0];
    var title = textOf(titleEl);
    var creators = filesIn(opf, 'creator').map(textOf).filter(Boolean);
    var author = creators.join(' · ');
    var langEl = filesIn(opf, 'language')[0];
    var language = textOf(langEl);

    /* --- manifest --- */
    var manifest = {};
    var items = filesIn(opf, 'item');
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var id = it.getAttribute('id');
      var href = it.getAttribute('href');
      if (!id || !href) continue;
      manifest[id] = {
        id: id,
        href: href,
        path: resolvePath(baseDir, href),
        type: it.getAttribute('media-type') || '',
        properties: it.getAttribute('properties') || ''
      };
    }

    /* --- spine --- */
    var spineEl = filesIn(opf, 'spine')[0];
    var spine = [];
    if (spineEl) {
      var refs = filesIn(spineEl, 'itemref');
      // filesIn 递归会拿到更深层的 itemref，这里按直接子节点过滤一次
      var direct = [];
      for (var k = 0; k < spineEl.children.length; k++) {
        var c = spineEl.children[k];
        if (c.localName === 'itemref') direct.push(c);
      }
      if (direct.length) refs = direct;
      for (var r = 0; r < refs.length; r++) {
        var idref = refs[r].getAttribute('idref');
        var m = manifest[idref];
        if (m && m.path) {
          spine.push({ path: m.path, linear: refs[r].getAttribute('linear') !== 'no' });
        }
      }
    }
    if (!spine.length) throw new Error('EPUB 中没有可阅读的章节');

    /* --- 封面 --- */
    var coverPath = null;
    var metaEls = filesIn(opf, 'meta');
    for (var mi = 0; mi < metaEls.length; mi++) {
      if (metaEls[mi].getAttribute('name') === 'cover') {
        var cvId = metaEls[mi].getAttribute('content');
        if (cvId && manifest[cvId]) coverPath = manifest[cvId].path;
      }
    }
    if (!coverPath) {
      for (var mid in manifest) {
        if (/cover-image/i.test(manifest[mid].properties)) { coverPath = manifest[mid].path; break; }
      }
    }
    if (!coverPath) {
      for (var mid2 in manifest) {
        var mm = manifest[mid2];
        if (/^image\//.test(mm.type) && /cover/i.test(mm.id + mm.href)) { coverPath = mm.path; break; }
      }
    }

    /* --- 目录 --- */
    var navPath = null, ncxPath = null;
    for (var id3 in manifest) {
      var m3 = manifest[id3];
      if (/\bnav\b/.test(m3.properties)) navPath = m3.path;
      if (m3.type === 'application/x-dtbncx+xml') ncxPath = m3.path;
    }
    if (!ncxPath && spineEl) {
      var tocId = spineEl.getAttribute('toc');
      if (tocId && manifest[tocId]) ncxPath = manifest[tocId].path;
    }

    var tocEntries = [];
    if (navPath) {
      try { tocEntries = await parseNavDoc(zip, navPath); } catch (e) { tocEntries = []; }
    }
    if (!tocEntries.length && ncxPath) {
      try { tocEntries = await parseNcx(zip, ncxPath); } catch (e) { tocEntries = []; }
    }

    return {
      title: title || '',
      author: author || '',
      language: language || '',
      opfPath: opfPath,
      opfDir: opfDir,
      spine: spine,
      manifest: manifest,
      coverPath: coverPath,
      tocEntries: tocEntries
    };
  }

  async function parseNavDoc(zip, navPath) {
    var txt = await zip.getText(navPath);
    if (!txt) return [];
    var doc = parseMarkup(txt, 'application/xhtml+xml') || parseMarkup(txt, 'text/html');
    if (!doc) return [];
    var navs = filesIn(doc, 'nav');
    var nav = null;
    for (var i = 0; i < navs.length; i++) {
      var t = navs[i].getAttribute('epub:type') || navs[i].getAttribute('role') || '';
      if (/toc/i.test(t)) { nav = navs[i]; break; }
    }
    if (!nav) nav = navs[0] || doc.body;
    if (!nav) return [];

    var dir = dirOf(navPath);
    var out = [];
    var anchors = filesIn(nav, 'a');
    for (var j = 0; j < anchors.length; j++) {
      var a = anchors[j];
      var href = a.getAttribute('href');
      var label = normalizeSpace(a.textContent || '');
      if (!href || !label) continue;
      out.push({ title: label, path: resolvePath(dir, href), level: depthOf(a) });
    }
    return out;
  }

  function depthOf(el) {
    var d = 0, p = el.parentNode;
    while (p && p.localName !== 'nav' && d < 4) {
      if (p.localName === 'ol' || p.localName === 'ul') d++;
      p = p.parentNode;
    }
    return Math.max(0, d - 1);
  }

  async function parseNcx(zip, ncxPath) {
    var txt = await zip.getText(ncxPath);
    if (!txt) return [];
    var doc = parseMarkup(txt, 'application/xml');
    if (!doc) return [];
    var dir = dirOf(ncxPath);
    var out = [];
    var points = filesIn(doc, 'navPoint');
    for (var i = 0; i < points.length; i++) {
      var np = points[i];
      var labelEl = filesIn(np, 'text')[0];
      var contentEl = filesIn(np, 'content')[0];
      if (!labelEl || !contentEl) continue;
      var src = contentEl.getAttribute('src');
      if (!src) continue;
      out.push({
        title: normalizeSpace(labelEl.textContent || ''),
        path: resolvePath(dir, src),
        level: Math.min(3, Number(np.getAttribute('playOrder') ? depthNcx(np) : depthNcx(np)))
      });
    }
    return out;
  }

  function depthNcx(np) {
    var d = 0, p = np.parentNode;
    while (p && p.localName !== 'navMap') {
      if (p.localName === 'navPoint') d++;
      p = p.parentNode;
      if (d > 4) break;
    }
    return d;
  }

  /* ---------------- 阅读器 ---------------- */

  class EpubReader {
    constructor(opts) {
      this.book = opts.book;
      this.blob = opts.blob;
      this.surface = opts.surface;
      this.content = opts.content;
      this.format = 'epub';

      this.zip = null;
      this.pkg = null;
      this.spine = [];
      this.pathToIndex = {};
      this.titles = [];
      this.toc = [];
      this.chapter = 0;
      this.ratio = 0;

      this._assetUrls = new Map();   // path -> blob url
      this._textCache = new Map();   // chapter index -> plain text
      this._scrollGuard = 0;
      this._dead = false;
      this._onScroll = null;
    }

    async load() {
      this.zip = await ZipArchive.open(this.blob);
      if (this._dead) return;
      this.pkg = await loadPackage(this.zip);
      if (this._dead) return;

      this.spine = this.pkg.spine;
      for (var i = 0; i < this.spine.length; i++) {
        this.pathToIndex[this.spine[i].path.toLowerCase()] = i;
        this.titles[i] = '';
      }

      // 目录 → 章节映射
      var seen = {};
      var toc = [];
      for (var t = 0; t < this.pkg.tocEntries.length; t++) {
        var e = this.pkg.tocEntries[t];
        var idx = this.pathToIndex[(e.path || '').toLowerCase()];
        if (idx === undefined) continue;
        if (seen[idx] !== undefined) continue;
        seen[idx] = toc.length;
        toc.push({ title: e.title, chapter: idx, level: e.level || 0 });
        if (!this.titles[idx]) this.titles[idx] = e.title;
      }
      this.toc = toc.length ? toc : this.spine.map(function (s, i) {
        return { title: '第 ' + (i + 1) + ' 章', chapter: i, level: 0 };
      });

      this.total = this.spine.length;
      this._bindScroll();
      return this;
    }

    _bindScroll() {
      var self = this;
      var timer = null;
      this._onScroll = function () {
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
          if (self._dead || self._scrollGuard) return;
          self.ratio = self._currentRatio();
          self.emitPos();
        }, 220);
      };
      this.surface.addEventListener('scroll', this._onScroll, { passive: true });
    }

    _currentRatio() {
      var s = this.surface;
      var max = s.scrollHeight - s.clientHeight;
      if (max <= 0) return 0;
      return Math.min(1, Math.max(0, s.scrollTop / max));
    }

    emitPos() {
      if (this.onPos) {
        try { this.onPos(this.getPos(), this); } catch (e) {}
      }
    }

    getPos() {
      this.ratio = this._currentRatio();
      return { chapter: this.chapter, ratio: this.ratio };
    }

    progress() {
      var total = this.total || 1;
      var p = (this.chapter + this.ratio) / total;
      return Math.min(1, Math.max(0, p));
    }

    pageInfo() {
      return (this.chapter + 1) + ' / ' + this.total;
    }

    chapterTitle() {
      return this.titles[this.chapter] || ('第 ' + (this.chapter + 1) + ' 章');
    }

    async render(chapterIndex, ratio) {
      if (this._dead) return;
      chapterIndex = Math.max(0, Math.min(this.total - 1, chapterIndex | 0));
      this.chapter = chapterIndex;
      this.surface.scrollTop = 0;

      var html = await this.chapterHTML(chapterIndex);
      if (this._dead) return;

      var title = this.chapterTitle();
      var footer = this._chapterFooter(chapterIndex);
      this.content.innerHTML =
        '<div class="chapter" data-ch="' + chapterIndex + '">' + html + '</div>' + footer;

      this._hardenLinks();
      this.emitPos();
      if (this.onChapter) this.onChapter(chapterIndex, title);
      if (this.onReady) this.onReady(this);

      var self = this;
      this._scrollGuard = 1;
      var target = typeof ratio === 'number' ? ratio : 0;
      var apply = function () {
        if (self._dead) return;
        var s = self.surface;
        var max = s.scrollHeight - s.clientHeight;
        s.scrollTop = max > 0 ? max * target : 0;
        self.ratio = target;
        self.emitPos();
      };
      apply();
      requestAnimationFrame(apply);
      setTimeout(function () { apply(); self._scrollGuard = 0; }, 260);
      setTimeout(apply, 700);
    }

    _chapterFooter(i) {
      var out = '<div class="chapter-nav">';
      out += i > 0
        ? '<button data-nav="prev">← 上一章</button>'
        : '<button data-nav="prev" disabled style="opacity:.35">已是第一章</button>';
      out += i < this.total - 1
        ? '<button data-nav="next">下一章 →</button>'
        : '<button data-nav="next" disabled style="opacity:.35">全书完</button>';
      out += '</div>';
      return out;
    }

    _hardenLinks() {
      var self = this;
      var as = this.content.querySelectorAll('a[href]');
      for (var i = 0; i < as.length; i++) {
        var a = as[i];
        var href = a.getAttribute('href') || '';
        if (href.charAt(0) === '#') {
          a.addEventListener('click', function (ev) {
            ev.preventDefault();
            var id = decodeURIComponent(this.getAttribute('href').slice(1));
            var target = self.content.querySelector('[id="' + id.replace(/"/g, '\\"') + '"]')
              || self.content.querySelector('[name="' + id.replace(/"/g, '\\"') + '"]');
            if (target) target.scrollIntoView({ block: 'start', behavior: 'smooth' });
          });
        }
      }
      var navs = this.content.querySelectorAll('[data-nav]');
      for (var n = 0; n < navs.length; n++) {
        (function (btn) {
          btn.addEventListener('click', function () {
            var dir = btn.getAttribute('data-nav');
            if (dir === 'next') self.goChapter(self.chapter + 1, 0);
            else self.goChapter(self.chapter - 1, 0);
          });
        })(navs[n]);
      }
    }

    goChapter(i, ratio) {
      if (i < 0 || i >= this.total) return;
      this.render(i, ratio || 0);
    }

    restore(pos) {
      if (!pos) return this.render(0, 0);
      return this.render(Math.min(pos.chapter || 0, this.total - 1), pos.ratio || 0);
    }

    nextPage() {
      var s = this.surface;
      var step = s.clientHeight * 0.94;
      var max = s.scrollHeight - s.clientHeight;
      if (s.scrollTop >= max - 8) {
        if (this.chapter < this.total - 1) this.render(this.chapter + 1, 0);
        return;
      }
      s.scrollTo({ top: Math.min(max, s.scrollTop + step), behavior: 'smooth' });
    }

    prevPage() {
      var s = this.surface;
      var step = s.clientHeight * 0.94;
      if (s.scrollTop <= 8) {
        if (this.chapter > 0) this.render(this.chapter - 1, 1);
        return;
      }
      s.scrollTo({ top: Math.max(0, s.scrollTop - step), behavior: 'smooth' });
    }

    /* ---------- 章节 HTML 构建 ---------- */

    async chapterHTML(index) {
      var path = this.spine[index].path;
      var raw = await this.zip.getText(path);
      if (raw == null) return '<p class="muted">（本章内容缺失）</p>';

      var doc = parseMarkup(raw, 'application/xhtml+xml') || parseMarkup(raw, 'text/html');
      if (!doc) {
        return '<p>' + escapeHtml(raw.replace(/<[^>]+>/g, ' ')).slice(0, 4000) + '</p>';
      }

      // 剥离外部样式与脚本
      var kill = ['script', 'style', 'link', 'base', 'title', 'meta'];
      for (var k = 0; k < kill.length; k++) {
        var nodes = doc.getElementsByTagName(kill[k]);
        while (nodes.length) nodes[0].parentNode.removeChild(nodes[0]);
      }
      var all = doc.getElementsByTagName('*');
      for (var ai = 0; ai < all.length; ai++) {
        var el = all[ai];
        if (el.attributes) {
          for (var aj = el.attributes.length - 1; aj >= 0; aj--) {
            var an = el.attributes[aj].name;
            if (/^on/i.test(an)) el.removeAttribute(an);
          }
        }
      }

      var body = doc.body || filesIn(doc, 'body')[0];
      if (!body) return '<p class="muted">（本章无内容）</p>';

      await this._inlineAssets(doc, body, path);

      var out = '';
      for (var c = 0; c < body.childNodes.length; c++) {
        var node = body.childNodes[c];
        if (node.nodeType === 1) {
          try { out += new XMLSerializer().serializeToString(node); }
          catch (e) { out += node.outerHTML || ''; }
        } else if (node.nodeType === 3) {
          var txt = node.nodeValue;
          if (txt && txt.trim()) out += '<p>' + escapeHtml(txt.trim()) + '</p>';
        }
      }
      if (!out.trim()) out = '<p class="muted">（本章无内容）</p>';
      return out;
    }

    async _inlineAssets(doc, body, docPath) {
      var baseDir = dirOf(docPath);
      var targets = [];
      var self = this;

      var els = body.getElementsByTagName('*');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.localName === 'img' || el.localName === 'source' || el.localName === 'audio' || el.localName === 'video') {
          if (el.hasAttribute('src')) targets.push({ el: el, attr: 'src', raw: el.getAttribute('src') });
        } else if (el.localName === 'image' || el.localName === 'use') {
          var h = el.getAttribute('href') || el.getAttribute('xlink:href') || attr(el, 'xlink:href');
          if (h) targets.push({ el: el, attr: el.hasAttribute('href') ? 'href' : 'xlink:href', raw: h });
        }
        if (el.hasAttribute && el.hasAttribute('style') && /url\(/.test(el.getAttribute('style'))) {
          var st = el.getAttribute('style');
          var rewritten = await this._rewriteCssUrls(st, baseDir);
          el.setAttribute('style', rewritten);
        }
      }

      // 并行解析资源
      var resolved = await Promise.all(targets.map(function (t) {
        return self._assetUrl(resolvePath(baseDir, t.raw)).catch(function () { return null; });
      }));

      for (var j = 0; j < targets.length; j++) {
        var t2 = targets[j];
        if (resolved[j]) {
          try { t2.el.setAttribute(t2.attr, resolved[j]); } catch (e) {
            try { t2.el.setAttributeNS(XLINK_NS, 'xlink:href', resolved[j]); } catch (e2) {}
          }
        } else if (t2.el.localName === 'img') {
          // 找不到图片就移除，避免出现破图标
          if (t2.el.parentNode) t2.el.parentNode.removeChild(t2.el);
        }
      }

      // 保留内联 svg 容器尺寸
      var svgs = body.getElementsByTagName('svg');
      for (var s = 0; s < svgs.length; s++) {
        if (!svgs[s].getAttribute('viewBox') && !svgs[s].getAttribute('width')) {
          svgs[s].setAttribute('viewBox', '0 0 600 800');
        }
        svgs[s].setAttribute('style', 'max-width:100%;height:auto;');
      }
    }

    async _rewriteCssUrls(css, baseDir) {
      var self = this;
      var re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
      var matches = [];
      var m;
      while ((m = re.exec(css)) !== null) matches.push({ full: m[0], raw: m[2] });
      for (var i = 0; i < matches.length; i++) {
        var url = await self._assetUrl(resolvePath(baseDir, matches[i].raw)).catch(function () { return null; });
        if (url) css = css.replace(matches[i].full, 'url("' + url + '")');
      }
      return css;
    }

    async _assetUrl(path) {
      if (!path) return null;
      var key = path.toLowerCase();
      if (this._assetUrls.has(key)) return this._assetUrls.get(key);
      var blob = await this.zip.getBlob(path);
      if (!blob) return null;
      var url = URL.createObjectURL(blob);
      this._assetUrls.set(key, url);
      return url;
    }

    /* ---------- 搜索 ---------- */

    async plainText(index) {
      if (this._textCache.has(index)) return this._textCache.get(index);
      var raw = await this.zip.getText(this.spine[index].path);
      var text = '';
      if (raw) {
        var doc = parseMarkup(raw, 'application/xhtml+xml') || parseMarkup(raw, 'text/html');
        text = doc ? normalizeSpace((doc.body || doc.documentElement).textContent || '') : normalizeSpace(raw.replace(/<[^>]+>/g, ' '));
      }
      this._textCache.set(index, text);
      return text;
    }

    async search(query, onProgress) {
      var q = String(query || '').trim();
      var results = [];
      if (!q) return results;
      var needle = q.toLowerCase();
      for (var i = 0; i < this.total; i++) {
        var text = await this.plainText(i);
        if (this._dead) return results;
        var lower = text.toLowerCase();
        var from = 0, hits = 0;
        while (hits < 6) {
          var at = lower.indexOf(needle, from);
          if (at < 0) break;
          var start = Math.max(0, at - 24);
          var end = Math.min(text.length, at + q.length + 34);
          results.push({
            chapter: i,
            chapterTitle: this.titles[i] || ('第 ' + (i + 1) + ' 章'),
            before: (start > 0 ? '…' : '') + text.slice(start, at),
            match: text.slice(at, at + q.length),
            after: text.slice(at + q.length, end) + (end < text.length ? '…' : '')
          });
          from = at + q.length;
          hits++;
          if (results.length >= 120) return results;
        }
        if (onProgress && (i % 12 === 0)) onProgress(i + 1, this.total);
      }
      return results;
    }

    jumpToResult(res, query) {
      var self = this;
      this.render(res.chapter, 0).then(function () {
        setTimeout(function () { self._scrollToQuery(query || res.match); }, 320);
      });
    }

    _scrollToQuery(q) {
      if (!q) return;
      var needle = q.toLowerCase();
      var walker = document.createTreeWalker(this.content, NodeFilter.SHOW_TEXT, null);
      var node, found = null;
      while ((node = walker.nextNode())) {
        if (node.nodeValue.toLowerCase().indexOf(needle) >= 0) { found = node; break; }
      }
      if (!found) return;
      var idx = found.nodeValue.toLowerCase().indexOf(needle);
      try {
        var range = document.createRange();
        range.setStart(found, idx);
        range.setEnd(found, Math.min(found.nodeValue.length, idx + needle.length));
        var rect = range.getBoundingClientRect();
        var surfaceRect = this.surface.getBoundingClientRect();
        this.surface.scrollTop += (rect.top - surfaceRect.top) - this.surface.clientHeight * 0.36;
        var mark = document.createElement('mark');
        range.surroundContents(mark);
      } catch (e) {}
    }

    destroy() {
      this._dead = true;
      if (this._onScroll) this.surface.removeEventListener('scroll', this._onScroll);
      var self = this;
      this._assetUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
      this._assetUrls.clear();
      this.content.innerHTML = '';
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  global.EpubReader = EpubReader;
  global.epubParseMeta = parseMeta;

})(window);
