/* ===========================================================
   最小 ZIP 读取器
   仅支持 store / deflate 两种压缩方式（EPUB、CBZ 均使用它们）
   依赖原生 DecompressionStream，iOS 16.4+ / 新版安卓均已支持
   =========================================================== */
(function (global) {
  'use strict';

  var SIG_EOCD = 0x06054b50;
  var SIG_CEN  = 0x02014b50;

  function normPath(p) {
    p = String(p).replace(/\\/g, '/');
    try { p = decodeURIComponent(p); } catch (e) {}
    p = p.replace(/^\.\//, '').replace(/^\/+/, '');
    return p;
  }

  function lowerKey(p) {
    return p.toLowerCase();
  }

  async function sliceBytes(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前系统版本过低，请升级到 iOS 16.4 或更高版本');
    }
    var ds = new DecompressionStream('deflate-raw');
    var stream = new Blob([bytes]).stream().pipeThrough(ds);
    var buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  class ZipArchive {
    constructor(blob, entries) {
      this.blob = blob;
      this.entries = entries;      // Map<lowerKey, entry>
      this._cache = new Map();     // lowerKey -> Uint8Array
    }

    static async open(blob) {
      if (!blob || !blob.size) throw new Error('文件为空');
      var tailLen = Math.min(blob.size, 66000);
      var tail = await sliceBytes(blob, blob.size - tailLen, blob.size);
      var dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

      var eocd = -1;
      for (var i = tail.length - 22; i >= 0; i--) {
        if (dv.getUint32(i, true) === SIG_EOCD) { eocd = i; break; }
      }
      if (eocd < 0) throw new Error('不是有效的 EPUB / ZIP 文件');

      var count = dv.getUint16(eocd + 10, true);
      var cdSize = dv.getUint32(eocd + 12, true);
      var cdOff = dv.getUint32(eocd + 16, true);
      if (cdOff === 0xffffffff || cdSize === 0xffffffff) {
        throw new Error('暂不支持 ZIP64 格式的电子书');
      }

      var cd = await sliceBytes(blob, cdOff, Math.min(cdOff + cdSize, blob.size));
      var cdv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
      var entries = new Map();
      var p = 0;
      for (var n = 0; n < count && p + 46 <= cd.length; n++) {
        if (cdv.getUint32(p, true) !== SIG_CEN) break;
        var method    = cdv.getUint16(p + 10, true);
        var compSize  = cdv.getUint32(p + 20, true);
        var size      = cdv.getUint32(p + 24, true);
        var nameLen   = cdv.getUint16(p + 28, true);
        var extraLen  = cdv.getUint16(p + 30, true);
        var cmtLen    = cdv.getUint16(p + 32, true);
        var lho       = cdv.getUint32(p + 42, true);
        var rawName   = new TextDecoder('utf-8').decode(cd.subarray(p + 46, p + 46 + nameLen));
        var name      = normPath(rawName);
        if (name && !name.endsWith('/')) {
          entries.set(lowerKey(name), { name: name, method: method, compSize: compSize, size: size, lho: lho });
        }
        p += 46 + nameLen + extraLen + cmtLen;
      }
      if (!entries.size) throw new Error('压缩包内容为空或已损坏');
      return new ZipArchive(blob, entries);
    }

    has(path) {
      return this.entries.has(lowerKey(normPath(path)));
    }

    names() {
      var out = [];
      this.entries.forEach(function (e) { out.push(e.name); });
      return out;
    }

    async getBytes(path) {
      var key = lowerKey(normPath(path));
      if (this._cache.has(key)) return this._cache.get(key);
      var entry = this.entries.get(key);
      if (!entry) return null;

      var head = await sliceBytes(this.blob, entry.lho, Math.min(entry.lho + 30, this.blob.size));
      var hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
      if (head.length < 30 || hv.getUint32(0, true) !== 0x04034b50) {
        throw new Error('文件头损坏：' + entry.name);
      }
      var fnLen = hv.getUint16(26, true);
      var exLen = hv.getUint16(28, true);
      var start = entry.lho + 30 + fnLen + exLen;
      var compLen = entry.compSize;
      if (!compLen && entry.size) compLen = entry.size;
      var data = await sliceBytes(this.blob, start, Math.min(start + compLen, this.blob.size));

      var out;
      if (entry.method === 0) {
        out = data;
      } else if (entry.method === 8) {
        try {
          out = await inflateRaw(data);
        } catch (err) {
          throw new Error('解压失败：' + entry.name);
        }
      } else {
        throw new Error('不支持的压缩方式(' + entry.method + ')：' + entry.name);
      }
      this._cache.set(key, out);
      return out;
    }

    async getText(path) {
      var bytes = await this.getBytes(path);
      if (!bytes) return null;
      return new TextDecoder('utf-8').decode(bytes);
    }

    async getBlob(path, type) {
      var bytes = await this.getBytes(path);
      if (!bytes) return null;
      return new Blob([bytes], { type: type || mimeOf(path) });
    }
  }

  var MIME_MAP = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
    css: 'text/css', js: 'text/javascript', mp3: 'audio/mpeg', m4a: 'audio/mp4',
    mp4: 'video/mp4', otf: 'font/otf', ttf: 'font/ttf', woff: 'font/woff', woff2: 'font/woff2',
    xhtml: 'application/xhtml+xml', html: 'text/html', xml: 'application/xml',
    ncx: 'application/x-dtbncx+xml', txt: 'text/plain'
  };
  function mimeOf(path) {
    var m = /\.([a-z0-9]+)$/i.exec(String(path));
    return (m && MIME_MAP[m[1].toLowerCase()]) || 'application/octet-stream';
  }

  global.ZipArchive = ZipArchive;
  global.zipMimeOf = mimeOf;
  global.zipNormPath = normPath;

})(window);
