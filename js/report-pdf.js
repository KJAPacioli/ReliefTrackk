/**
 * ReportPDF — builds a real PDF file (A4) from a structured report model, with no external libraries.
 *
 *   ReportPDF.build(model, { logo: Uint8Array|null }) -> Uint8Array
 *
 * model = { title, subtitle, lines:[string], sections:[{ heading, blocks:[ block ] }], footer }
 * block = { type:'p', text, tone?:'note' }
 *       | { type:'bullets', items:[{ text, tag? }] }
 *       | { type:'table', headers:[string], rows:[[string]], widths?:[fraction] }
 *       | { type:'bars', items:[{ label, value, text }] }
 *
 * Standard Helvetica fonts (no embedding needed). Text is converted to WinAnsi; anything outside it becomes '?'.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReportPDF = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PW = 595.28, PH = 841.89, M = 46, CW = PW - 2 * M;
  var GREEN = [0.102, 0.227, 0.051], MID = [0.239, 0.478, 0.149], LIGHT = [0.949, 0.984, 0.937], LINE = [0.84, 0.9, 0.78], INK = [0.07, 0.15, 0.04], MUTED = [0.35, 0.45, 0.28];
  // Helvetica advance widths (1/1000 em) for ASCII 32..126
  var W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
  var SUBS = { '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u00A0': ' ', '\u2192': '->', '\u2264': '<=', '\u2265': '>=', '\u00B7': '-', '\u2022': '-', '\u2713': 'v' };

  function clean(s) {
    return String(s == null ? '' : s).replace(/[\u2018\u2019\u201C\u201D\u2013\u2014\u2026\u00A0\u2192\u2264\u2265\u00B7\u2022\u2713]/g, function (c) { return SUBS[c]; })
      .replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7E\u00F1\u00D1\u00E9\u00E1\u00ED\u00F3\u00FA]/g, '?');
  }
  function cw(ch, size, bold) { var c = ch.charCodeAt(0), w = c >= 32 && c <= 126 ? W[c - 32] : 556; return w * size / 1000 * (bold ? 1.06 : 1); }
  function tw(s, size, bold) { var t = 0; for (var i = 0; i < s.length; i++) t += cw(s[i], size, bold); return t; }
  function wrap(text, size, bold, width) {
    var words = clean(text).split(' ').filter(Boolean), lines = [], cur = '';
    words.forEach(function (w) {
      while (tw(w, size, bold) > width) {                               // very long token: hard-split
        var k = 1; while (k < w.length && tw(w.slice(0, k + 1), size, bold) <= width) k++;
        if (cur) { lines.push(cur); cur = ''; } lines.push(w.slice(0, k)); w = w.slice(k);
      }
      var t = cur ? cur + ' ' + w : w;
      if (tw(t, size, bold) <= width) cur = t; else { if (cur) lines.push(cur); cur = w; }
    });
    if (cur) lines.push(cur); return lines.length ? lines : [''];
  }
  function esc(s) { return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\u00A0-\u00FF]/g, function (c) { return '\\' + ('00' + c.charCodeAt(0).toString(8)).slice(-3); }); }
  function rg(c) { return c[0].toFixed(3) + ' ' + c[1].toFixed(3) + ' ' + c[2].toFixed(3); }
  function n(v) { return (Math.round(v * 100) / 100).toString(); }

  /** JPEG header -> { w, h, comps } (baseline/progressive), or null. */
  function jpegInfo(b) {
    if (!b || b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return null;
    var i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xFF) { i++; continue; }
      var m = b[i + 1]; if (m === 0xD8 || (m >= 0xD0 && m <= 0xD7) || m === 0x01) { i += 2; continue; }
      var len = (b[i + 2] << 8) | b[i + 3];
      if ((m >= 0xC0 && m <= 0xCF) && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], comps: b[i + 9] };
      i += 2 + len;
    }
    return null;
  }

  function build(model, opts) {
    opts = opts || {}; var logo = opts.logo ? jpegInfo(opts.logo) : null; if (logo && logo.comps !== 3 && logo.comps !== 1) logo = null;
    var pages = [], ops, y;
    function newPage() { ops = []; pages.push(ops); y = PH - M; }
    function room(h) { if (y - h < M + 22) { newPage(); return true; } return false; }
    function text(x, yy, s, size, bold, color) { ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf ' + rg(color || INK) + ' rg ' + n(x) + ' ' + n(yy) + ' Td (' + esc(clean(s)) + ') Tj ET'); }
    function rect(x, yy, w, h, color) { ops.push(rg(color) + ' rg ' + n(x) + ' ' + n(yy) + ' ' + n(w) + ' ' + n(h) + ' re f'); }
    function hline(yy, color) { ops.push(rg(color || LINE) + ' RG 0.6 w ' + n(M) + ' ' + n(yy) + ' m ' + n(PW - M) + ' ' + n(yy) + ' l S'); }

    newPage();
    // ── header with logo ──
    var tx = M;
    if (logo) { var ls = 46; ops.push('q ' + n(ls) + ' 0 0 ' + n(ls) + ' ' + n(M) + ' ' + n(y - ls) + ' cm /Logo Do Q'); tx = M + ls + 12; }
    text(tx, y - 14, 'ReliefTrack', 11, true, MID);
    wrap(model.title, 17, true, CW - (tx - M)).forEach(function (l, i) { text(tx, y - 33 - i * 20, l, 17, true, GREEN); });
    var hh = Math.max(logo ? 46 : 0, 33 + wrap(model.title, 17, true, CW - (tx - M)).length * 20 - 6);
    y -= hh + 6; hline(y); y -= 14;
    (model.lines || []).forEach(function (l) { wrap(l, 9, false, CW).forEach(function (s) { room(13); text(M, y - 9, s, 9, false, MUTED); y -= 12; }); });
    y -= 6;

    (model.sections || []).forEach(function (sec) {
      room(46); y -= 8; rect(M, y - 19, CW, 20, LIGHT); rect(M, y - 19, 3, 20, MID); text(M + 10, y - 13, sec.heading, 11, true, GREEN); y -= 28;
      (sec.blocks || []).forEach(function (b) {
        if (b.type === 'p') {
          var sub = b.tone === 'sub', col = b.tone === 'note' ? MUTED : (sub ? GREEN : INK), sz = b.tone === 'note' ? 8.5 : 9.5;
          if (sub) room(34);                                    // keep a sub-heading together with what follows it
          wrap(b.text, sz, sub, CW).forEach(function (s) { room(13); text(M, y - 9, s, sz, sub, col); y -= 13; }); y -= sub ? 2 : 4;
        } else if (b.type === 'bullets') {
          (b.items || []).forEach(function (it) {
            var tag = it.tag ? it.tag.toUpperCase() + '  ' : '', tagW = it.tag ? tw(tag, 7.5, true) + 4 : 0, ls2 = wrap(it.text, 9.5, false, CW - 14 - tagW);
            room(ls2.length * 13 + 3); rect(M + 2, y - 8, 3, 3, MID);
            if (it.tag) text(M + 12, y - 9, tag, 7.5, true, it.tag === 'critical' ? [0.7, 0.15, 0.12] : it.tag === 'warning' ? [0.6, 0.41, 0] : MUTED);
            ls2.forEach(function (s, i) { text(M + 12 + tagW, y - 9 - i * 13, s, 9.5, false, INK); }); y -= ls2.length * 13 + 3;
          }); y -= 4;
        } else if (b.type === 'table') {
          var cols = b.headers.length, fr = b.widths || b.headers.map(function () { return 1 / cols; }), ws = fr.map(function (f) { return f * CW; });
          var drawHead = function () {
            var hl = b.headers.map(function (h, i) { return wrap(h, 8, true, ws[i] - 8); }), hgt = Math.max.apply(null, hl.map(function (l) { return l.length; })) * 10 + 8;
            rect(M, y - hgt, CW, hgt, MID); var x = M; hl.forEach(function (l, i) { l.forEach(function (s, k) { text(x + 4, y - 11 - k * 10, s, 8, true, [1, 1, 1]); }); x += ws[i]; }); y -= hgt;
          };
          room(40); drawHead();
          b.rows.forEach(function (row, ri) {
            var cl = row.map(function (c, i) { return wrap(c, 8.5, false, ws[i] - 8); }), hgt = Math.max.apply(null, cl.map(function (l) { return l.length; })) * 11 + 6;
            if (room(hgt)) drawHead();
            if (ri % 2) rect(M, y - hgt, CW, hgt, LIGHT);
            var x = M; cl.forEach(function (l, i) { l.forEach(function (s, k) { text(x + 4, y - 10 - k * 11, s, 8.5, false, INK); }); x += ws[i]; }); y -= hgt;
          });
          hline(y); y -= 10;
        } else if (b.type === 'bars') {
          var max = Math.max.apply(null, [1].concat(b.items.map(function (i) { return i.value; }))), lw = 118, bw = CW - lw - 96;
          b.items.forEach(function (it) {
            room(16); text(M, y - 10, it.label, 8.5, false, INK); rect(M + lw, y - 11, bw, 9, LIGHT);
            if (it.value > 0) rect(M + lw, y - 11, Math.max(1.5, bw * it.value / max), 9, MID); text(M + lw + bw + 8, y - 10, it.text, 8.5, true, GREEN); y -= 16;
          }); y -= 6;
        }
      });
    });
    if (model.footer) { y -= 6; wrap(model.footer, 8, false, CW).forEach(function (s) { room(11); text(M, y - 8, s, 8, false, MUTED); y -= 11; }); }

    // ── assemble ──
    var total = pages.length, objs = [], hasLogo = !!logo;
    var add = function (b) { objs.push(b); return objs.length; };              // returns object number
    var catalog = add(null), pagesObj = add(null), f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'), f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    var img = null; if (hasLogo) img = add({ stream: opts.logo, dict: '<< /Type /XObject /Subtype /Image /Width ' + logo.w + ' /Height ' + logo.h + ' /ColorSpace /' + (logo.comps === 3 ? 'DeviceRGB' : 'DeviceGray') + ' /BitsPerComponent 8 /Filter /DCTDecode' });
    var kids = [];
    pages.forEach(function (p, i) {
      var foot = 'BT /F1 8 Tf ' + rg(MUTED) + ' rg ' + n(M) + ' ' + n(M - 18) + ' Td (' + esc(clean('ReliefTrack - Barangay Sta. Fe, San Marcelino, Zambales')) + ') Tj ET\n' +
        'BT /F1 8 Tf ' + rg(MUTED) + ' rg ' + n(PW - M - 52) + ' ' + n(M - 18) + ' Td (' + esc('Page ' + (i + 1) + ' of ' + total) + ') Tj ET\n' + rg(LINE) + ' RG 0.6 w ' + n(M) + ' ' + n(M - 8) + ' m ' + n(PW - M) + ' ' + n(M - 8) + ' l S\n';
      var content = add({ stream: p.join('\n') + '\n' + foot, text: true, dict: '<<' });
      var pg = add('<< /Type /Page /Parent ' + pagesObj + ' 0 R /MediaBox [0 0 ' + n(PW) + ' ' + n(PH) + '] /Resources << /Font << /F1 ' + f1 + ' 0 R /F2 ' + f2 + ' 0 R >>' + (hasLogo ? ' /XObject << /Logo ' + img + ' 0 R >>' : '') + ' >> /Contents ' + content + ' 0 R >>');
      kids.push(pg);
    });
    objs[catalog - 1] = '<< /Type /Catalog /Pages ' + pagesObj + ' 0 R >>';
    objs[pagesObj - 1] = '<< /Type /Pages /Count ' + total + ' /Kids [' + kids.map(function (k) { return k + ' 0 R'; }).join(' ') + '] >>';
    var info = add('<< /Title (' + esc(clean(model.title)) + ') /Producer (ReliefTrack) /Creator (ReliefTrack) >>');

    var chunks = [], offsets = [], pos = 0;
    function push(b) { var u = typeof b === 'string' ? toBytes(b) : b; chunks.push(u); pos += u.length; }
    push('%PDF-1.4\n%\u00E2\u00E3\u00CF\u00D3\n');
    objs.forEach(function (o, i) {
      offsets.push(pos); push((i + 1) + ' 0 obj\n');
      if (typeof o === 'string') push(o + '\n');
      else { var data = typeof o.stream === 'string' ? toBytes(o.stream) : o.stream; push(o.dict + ' /Length ' + data.length + ' >>\nstream\n'); push(data); push('\nendstream\n'); }
      push('endobj\n');
    });
    var xref = pos; push('xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n');
    offsets.forEach(function (o) { push(('0000000000' + o).slice(-10) + ' 00000 n \n'); });
    push('trailer\n<< /Size ' + (objs.length + 1) + ' /Root ' + catalog + ' 0 R /Info ' + info + ' 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    var out = new Uint8Array(pos), p0 = 0; chunks.forEach(function (c) { out.set(c, p0); p0 += c.length; });
    return out;
  }
  function toBytes(s) { var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; }

  return { build: build, clean: clean, textWidth: tw, jpegInfo: jpegInfo };
});
