/* ===========================================================
   PDF 阅读引擎（基于 pdf.js）
   - 占位符 + 视口内才渲染，几百页也不卡
   - 适配宽度、支持深色反色、保存页码
   =========================================================== */
(function (global) {
  'use strict';

  var pdfjsLib = global.pdfjsLib;
  if (pdfjsLib) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
  }

  async function openDoc(blob) {
    var buf = await blob.arrayBuffer();
    return pdfjsLib.getDocument({
      data: buf,
      isEvalSupported: false,
      useSystemFonts: true
    }).promise;
  }

  async function parseMeta(blob) {
    var doc = await openDoc(blob);
    var title = '';
    try {
      var meta = await doc.getMetadata();
      title = (meta.info && meta.info.Title) || '';
      title = String(title).replace(/\s+/g, ' ').trim();
    } catch (e) {}
    var pages = doc.numPages;
    var cover = null;
    try {
      cover = await renderCover(doc, 1);
    } catch (e) { cover = null; }
    try { doc.destroy(); } catch (e2) {}
    return { title: title, pages: pages, cover: cover };
  }

  async function renderCover(doc, pageNo) {
    var page = await doc.getPage(pageNo);
    var vp1 = page.getViewport({ scale: 1 });
    var targetW = 320;
    var scale = targetW / vp1.width;
    var vp = page.getViewport({ scale: scale });
    var canvas = document.createElement('canvas');
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, intent: 'display' }).promise;
    return await new Promise(function (resolve) {
      canvas.toBlob(function (b) { resolve(b); }, 'image/jpeg', 0.82);
    });
  }

  class PdfReader {
    constructor(opts) {
      this.book = opts.book;
      this.blob = opts.blob;
      this.surface = opts.surface;
      this.content = opts.content;
      this.format = 'pdf';

      this.doc = null;
      this.total = 0;
      this.chapter = 0;      // 当前页码（0 基）
      this.ratio = 0;
      this._dead = false;
      this._pages = [];      // {el, canvas, rendered, rendering, page, vp}
      this._io = null;
      this._queue = [];
      this._busy = false;
      this._onScroll = null;
      this._timer = null;
      this._width = 0;
      this._baseHeight = 1.414;
    }

    async load() {
      this.doc = await openDoc(this.blob);
      if (this._dead) return;
      this.total = this.doc.numPages;

      var first = await this.doc.getPage(1);
      var vp1 = first.getViewport({ scale: 1 });
      this._baseHeight = vp1.height / vp1.width;

      this._buildPlaceholders();

      var self = this;
      this._onScroll = function () {
        if (self._timer) clearTimeout(self._timer);
        self._timer = setTimeout(function () {
          if (self._dead) return;
          self._updatePageFromScroll();
          self.emitPos();
        }, 160);
      };
      this.surface.addEventListener('scroll', this._onScroll, { passive: true });

      this._io = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          var idx = Number(entries[i].target.dataset.page);
          if (entries[i].isIntersecting) self._enqueue(idx);
        }
      }, { root: this.surface, rootMargin: '900px 0px' });

      this._resizeObserver = new ResizeObserver(function () {
        if (self._dead) return;
        var w = self.surface.clientWidth;
        if (Math.abs(w - self._width) > 4) {
          clearTimeout(self._relayoutTimer);
          self._relayoutTimer = setTimeout(function () { self._relayout(); }, 220);
        }
      });
      this._resizeObserver.observe(this.surface);

      return this;
    }

    _buildPlaceholders() {
      this._width = this.surface.clientWidth || 375;
      var w = this._width;
      var h = Math.round(w * this._baseHeight);
      var frag = document.createDocumentFragment();
      this._pages = [];
      for (var i = 0; i < this.total; i++) {
        var el = document.createElement('div');
        el.className = 'pdf-page';
        el.dataset.page = i;
        el.style.width = w + 'px';
        el.style.height = h + 'px';
        el.innerHTML = '<div class="pdf-ph">' + (i + 1) + '</div>';
        frag.appendChild(el);
        this._pages.push({ el: el, rendered: false, rendering: false, page: null });
      }
      this.content.innerHTML = '';
      this.content.appendChild(frag);
      this.content.style.padding = 'calc(var(--safe-t) + 10px) 0 12vh';
      if (this._io) {
        for (var j = 0; j < this._pages.length; j++) this._io.unobserve(this._pages[j].el);
        for (var k = 0; k < this._pages.length; k++) this._io.observe(this._pages[k].el);
      }
    }

    _relayout() {
      var w = this.surface.clientWidth;
      var scrollRatio = this._scrollRatio();
      this._baseHeight = this._baseHeight || 1.414;
      var h = Math.round(w * this._baseHeight);
      this._width = w;
      for (var i = 0; i < this._pages.length; i++) {
        var p = this._pages[i];
        p.el.style.width = w + 'px';
        if (!p.rendered && !p.rendering) p.el.style.height = h + 'px';
      }
      // 视口内的页面按新宽度重画
      for (var j = 0; j < this._pages.length; j++) {
        if (this._pages[j].rendered) {
          this._pages[j].rendered = false;
          if (this._pages[j].canvas) {
            this._pages[j].canvas.remove();
            this._pages[j].canvas = null;
            this._pages[j].el.innerHTML = '<div class="pdf-ph">' + (j + 1) + '</div>';
            this._pages[j].el.style.height = h + 'px';
          }
        }
      }
      this.surface.scrollTop = this._scrollRatio() >= 0 ? scrollRatio * (this.surface.scrollHeight - this.surface.clientHeight) : 0;
      for (var k = 0; k < this.total; k++) this._enqueue(k);
    }

    _scrollRatio() {
      var max = this.surface.scrollHeight - this.surface.clientHeight;
      if (max <= 0) return 0;
      return this.surface.scrollTop / max;
    }

    _enqueue(idx) {
      var p = this._pages[idx];
      if (!p || p.rendered || p.rendering) return;
      if (this._queue.indexOf(idx) >= 0) return;
      this._queue.push(idx);
      this._pump();
    }

    async _pump() {
      if (this._busy || this._dead) return;
      if (!this._queue.length) return;
      this._busy = true;
      // 优先渲染离当前视口最近的
      var self = this;
      var cur = this.chapter;
      this._queue.sort(function (a, b) { return Math.abs(a - cur) - Math.abs(b - cur); });
      var idx = this._queue.shift();
      try { await this._renderPage(idx); } catch (e) {}
      this._busy = false;
      if (this._queue.length) setTimeout(function () { self._pump(); }, 16);
    }

    async _renderPage(idx) {
      var p = this._pages[idx];
      if (!p || p.rendered || p.rendering || this._dead) return;
      p.rendering = true;
      try {
        var page = await this.doc.getPage(idx + 1);
        if (this._dead) return;
        var vp1 = page.getViewport({ scale: 1 });
        var cssW = this.surface.clientWidth || this._width;
        var scale = cssW / vp1.width;
        var vp = page.getViewport({ scale: scale });
        var dpr = Math.min(global.devicePixelRatio || 1, 2);

        var canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = Math.floor(vp.width) + 'px';
        canvas.style.height = Math.floor(vp.height) + 'px';
        var ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);

        await page.render({ canvasContext: ctx, viewport: vp, intent: 'display' }).promise;
        if (this._dead) return;

        p.el.innerHTML = '';
        p.el.style.height = Math.floor(vp.height) + 'px';
        p.el.style.width = Math.floor(vp.width) + 'px';
        p.el.appendChild(canvas);
        p.canvas = canvas;
        p.page = page;
        p.rendered = true;
      } catch (e) {
        p.el.innerHTML = '<div class="pdf-ph">第 ' + (idx + 1) + ' 页解析失败</div>';
      } finally {
        p.rendering = false;
      }
    }

    _updatePageFromScroll() {
      var top = this.surface.scrollTop;
      var pick = 0;
      for (var i = 0; i < this._pages.length; i++) {
        var el = this._pages[i].el;
        if (el.offsetTop <= top + 8) pick = i;
        else break;
      }
      this.chapter = pick;
      var el = this._pages[pick].el;
      var h = el.offsetHeight || 1;
      this.ratio = Math.min(1, Math.max(0, (top - el.offsetTop + 8) / h));
    }

    emitPos() { if (this.onPos) { try { this.onPos(this.getPos(), this); } catch (e) {} } }
    getPos() {
      this._updatePageFromScroll();
      return { page: this.chapter, ratio: this.ratio };
    }
    progress() { return this.total ? (this.chapter + this.ratio) / this.total : 0; }
    pageInfo() { return (this.chapter + 1) + ' / ' + this.total; }
    chapterTitle() { return '第 ' + (this.chapter + 1) + ' 页'; }

    async loadToc() {
      var out = [];
      try {
        var outline = await this.doc.getOutline();
        if (!outline || !outline.length) return out;
        var self = this;
        async function walk(items, level) {
          for (var i = 0; i < items.length; i++) {
            var it = items[i];
            var pageIdx = await destToPage(self.doc, it.dest);
            if (pageIdx != null) out.push({ title: it.title || ('第 ' + (pageIdx + 1) + ' 页'), chapter: pageIdx, level: level });
            if (it.items && it.items.length) await walk(it.items, level + 1);
          }
        }
        await walk(outline, 0);
      } catch (e) {}
      return out;
    }

    async render(index, ratio) {
      if (this._dead) return;
      index = Math.max(0, Math.min(this.total - 1, index | 0));
      this.chapter = index;
      var p = this._pages[index];
      if (p) {
        this.surface.scrollTop = p.el.offsetTop;
        this._enqueue(index);
      }
      this.emitPos();
      if (this.onChapter) this.onChapter(index, this.chapterTitle());
      if (this.onReady) this.onReady(this);

      var self = this;
      setTimeout(function () {
        if (self._dead) return;
        var pp = self._pages[index];
        if (pp && typeof ratio === 'number' && ratio > 0) {
          self.surface.scrollTop = pp.el.offsetTop + pp.el.offsetHeight * ratio;
        }
        self._updatePageFromScroll();
        self.emitPos();
      }, 200);
    }

    goChapter(i, ratio) { if (i >= 0 && i < this.total) this.render(i, ratio || 0); }
    restore(pos) {
      if (!pos) return this.render(0, 0);
      return this.render(Math.min(pos.page || 0, this.total - 1), pos.ratio || 0);
    }

    nextPage() {
      var n = Math.min(this.total - 1, this.chapter + 1);
      var el = this._pages[n].el;
      this.surface.scrollTo({ top: el.offsetTop, behavior: 'smooth' });
      this.chapter = n;
      this.ratio = 0;
      this.emitPos();
    }

    prevPage() {
      var p = this._pages[this.chapter];
      if (p && this.surface.scrollTop - p.el.offsetTop > 40) {
        this.surface.scrollTo({ top: p.el.offsetTop, behavior: 'smooth' });
        return;
      }
      var n = Math.max(0, this.chapter - 1);
      this.surface.scrollTo({ top: this._pages[n].el.offsetTop, behavior: 'smooth' });
      this.chapter = n;
      this.ratio = 0;
      this.emitPos();
    }

    async search() { return []; }

    destroy() {
      this._dead = true;
      if (this._onScroll) this.surface.removeEventListener('scroll', this._onScroll);
      if (this._io) this._io.disconnect();
      if (this._resizeObserver) this._resizeObserver.disconnect();
      try { this.doc.destroy(); } catch (e) {}
      this.content.innerHTML = '';
      this.content.style.padding = '';
    }
  }

  async function destToPage(doc, dest) {
    try {
      var d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
      if (!d) return null;
      if (typeof d[0] === 'string' || d[0] instanceof String) return null;
      var idx = await doc.getPageIndex(d[0]);
      return idx;
    } catch (e) { return null; }
  }

  global.PdfReader = PdfReader;
  global.pdfParseMeta = parseMeta;

})(window);
