/* ===========================================================
   TXT 阅读引擎
   - 自动识别 UTF-8 / GBK / GB18030 编码
   - 按「第 X 章」「Chapter N」「序章 / 番外」等规则切分章节
   - 没有章节标记的大文件按字数均分，避免单章过大卡顿
   =========================================================== */
(function (global) {
  'use strict';

  var CH_HEAD = /^\s*(?:第\s*[0-9０-９零〇一二三四五六七八九十百千万两]{1,12}\s*[章节節回卷篇集部话話幕][^\n]{0,44}|(?:序章|序言|楔子|引子|前言|后记|後記|尾声|尾聲|终章|終章|番外|外传|外傳)[^\n]{0,36}|(?:Chapter|CHAPTER|chapter)\s*[0-9IVXLCivxlc]+[^\n]{0,44}|(?:卷[一二三四五六七八九十][^\n]{0,30}))\s*$/;

  function decodeText(buf) {
    var bytes = new Uint8Array(buf);
    // BOM
    if (bytes.length > 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    if (bytes.length > 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      try { return new TextDecoder('utf-16le').decode(bytes.subarray(2)); } catch (e) {}
    }
    if (bytes.length > 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      try { return new TextDecoder('utf-16be').decode(bytes.subarray(2)); } catch (e) {}
    }
    // 严格 UTF-8 试探
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {}
    // 中文老书常见 GBK
    var labels = ['gbk', 'gb18030', 'big5'];
    for (var i = 0; i < labels.length; i++) {
      try {
        return new TextDecoder(labels[i], { fatal: false }).decode(bytes);
      } catch (e2) {}
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function splitChapters(text) {
    var lines = text.split('\n');
    var chapters = [];
    var offset = 0;
    var current = null;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var lineLen = line.length + 1;
      var trimmed = line.replace(/\s+$/, '');
      if (trimmed.length > 0 && trimmed.length <= 50 && CH_HEAD.test(trimmed)) {
        if (current) {
          current.end = offset;
          chapters.push(current);
        }
        current = { title: trimmed.trim(), start: offset, end: text.length };
      }
      offset += lineLen;
    }
    if (current) {
      current.end = text.length;
      chapters.push(current);
    }

    // 章节太少 → 退回按长度切分
    if (chapters.length < 3) {
      var size = 6000;
      var out = [];
      var pos = 0;
      var n = 0;
      while (pos < text.length) {
        n++;
        var end = Math.min(text.length, pos + size);
        if (end < text.length) {
          // 尽量在空行处断开
          var probe = text.indexOf('\n\n', end);
          if (probe > 0 && probe - end < 1200) end = probe;
        }
        out.push({ title: '第 ' + n + ' 节', start: pos, end: end });
        pos = end;
      }
      if (!out.length) out.push({ title: '正文', start: 0, end: text.length });
      return out;
    }
    return chapters;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function chapterToHTML(block) {
    var paras = block.split(/\n+/);
    var out = [];
    for (var i = 0; i < paras.length; i++) {
      var p = paras[i].replace(/\u3000/g, ' ').trim();
      if (!p) continue;
      out.push('<p class="indent">' + escapeHtml(p) + '</p>');
    }
    return out.join('');
  }

  class TxtReader {
    constructor(opts) {
      this.book = opts.book;
      this.blob = opts.blob;
      this.surface = opts.surface;
      this.content = opts.content;
      this.format = 'txt';

      this.text = '';
      this.chapters = [];
      this.chapter = 0;
      this.ratio = 0;
      this.total = 0;
      this._dead = false;
      this._scrollGuard = 0;
      this._onScroll = null;
      this.encoding = 'utf-8';
    }

    async load() {
      var buf = await this.blob.arrayBuffer();
      if (this._dead) return;
      this.text = decodeText(buf).replace(/\r\n?/g, '\n');
      if (this.text.charCodeAt(0) === 0xFEFF) this.text = this.text.slice(1);
      this.chapters = splitChapters(this.text);
      this.total = this.chapters.length;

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
      return this;
    }

    _currentRatio() {
      var s = this.surface;
      var max = s.scrollHeight - s.clientHeight;
      if (max <= 0) return 0;
      return Math.min(1, Math.max(0, s.scrollTop / max));
    }

    emitPos() {
      if (this.onPos) { try { this.onPos(this.getPos(), this); } catch (e) {} }
    }

    getPos() {
      this.ratio = this._currentRatio();
      return { chapter: this.chapter, ratio: this.ratio };
    }
    progress() { return Math.min(1, Math.max(0, (this.chapter + this.ratio) / (this.total || 1))); }
    pageInfo() { return (this.chapter + 1) + ' / ' + this.total; }
    chapterTitle() {
      var c = this.chapters[this.chapter];
      return c ? c.title : '正文';
    }

    get toc() {
      var self = this;
      return this.chapters.map(function (c, i) { return { title: c.title, chapter: i, level: 0 }; });
    }

    async render(index, ratio) {
      if (this._dead) return;
      index = Math.max(0, Math.min(this.total - 1, index | 0));
      this.chapter = index;
      this.surface.scrollTop = 0;

      var c = this.chapters[index];
      var body = this.text.slice(c.start, c.end);
      // 去掉重复的章节标题行
      var firstLine = body.split('\n')[0] || '';
      if (firstLine.trim() === c.title) body = body.slice(firstLine.length);

      var html = '<div class="chapter" data-ch="' + index + '">' +
        '<div class="chapter-divider">' + escapeHtml(c.title) + '</div>' +
        chapterToHTML(body) + '</div>' + this._footer(index);

      this.content.innerHTML = html;
      this._bindNav();
      this.emitPos();
      if (this.onChapter) this.onChapter(index, c.title);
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
      setTimeout(function () { apply(); self._scrollGuard = 0; }, 240);
    }

    _footer(i) {
      var out = '<div class="chapter-nav">';
      out += i > 0 ? '<button data-nav="prev">← 上一章</button>' : '<button disabled style="opacity:.35">已是第一章</button>';
      out += i < this.total - 1 ? '<button data-nav="next">下一章 →</button>' : '<button disabled style="opacity:.35">全书完</button>';
      out += '</div>';
      return out;
    }

    _bindNav() {
      var self = this;
      var btns = this.content.querySelectorAll('[data-nav]');
      for (var i = 0; i < btns.length; i++) {
        (function (b) {
          b.addEventListener('click', function () {
            if (b.getAttribute('data-nav') === 'next') self.goChapter(self.chapter + 1, 0);
            else self.goChapter(self.chapter - 1, 0);
          });
        })(btns[i]);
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
      var max = s.scrollHeight - s.clientHeight;
      if (s.scrollTop >= max - 8) {
        if (this.chapter < this.total - 1) this.render(this.chapter + 1, 0);
        return;
      }
      s.scrollTo({ top: Math.min(max, s.scrollTop + s.clientHeight * 0.94), behavior: 'smooth' });
    }

    prevPage() {
      var s = this.surface;
      if (s.scrollTop <= 8) {
        if (this.chapter > 0) this.render(this.chapter - 1, 1);
        return;
      }
      s.scrollTo({ top: Math.max(0, s.scrollTop - s.clientHeight * 0.94), behavior: 'smooth' });
    }

    async search(query, onProgress) {
      var q = String(query || '').trim();
      if (!q) return [];
      var needle = q.toLowerCase();
      var results = [];
      for (var i = 0; i < this.total; i++) {
        var c = this.chapters[i];
        var block = this.text.slice(c.start, c.end);
        var lower = block.toLowerCase();
        var from = 0, hits = 0;
        while (hits < 6) {
          var at = lower.indexOf(needle, from);
          if (at < 0) break;
          var start = Math.max(0, at - 24);
          var end = Math.min(block.length, at + q.length + 34);
          results.push({
            chapter: i,
            chapterTitle: c.title,
            before: (start > 0 ? '…' : '') + block.slice(start, at).replace(/\n/g, ' '),
            match: block.slice(at, at + q.length),
            after: block.slice(at + q.length, end).replace(/\n/g, ' ') + (end < block.length ? '…' : '')
          });
          from = at + q.length;
          hits++;
          if (results.length >= 120) return results;
        }
        if (onProgress) onProgress(i + 1, this.total);
        if (i % 40 === 0) await new Promise(function (r) { setTimeout(r, 0); });
      }
      return results;
    }

    jumpToResult(res, query) {
      var self = this;
      this.render(res.chapter, 0).then(function () {
        setTimeout(function () { self._scrollToQuery(query || res.match); }, 260);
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
      this.content.innerHTML = '';
    }
  }

  global.TxtReader = TxtReader;
  global.txtDecode = decodeText;
  global.txtSplitChapters = splitChapters;

})(window);
