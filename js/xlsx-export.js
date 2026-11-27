/**
 * XlsxExport - Zero-dependency pure JavaScript OOXML (.xlsx) workbook generator.
 * Builds valid uncompressed PKZIP (.xlsx) archives with custom column widths,
 * merged title banners, styled table headers, borders, and total rows.
 * Works offline in browsers and headless Node/JSDOM test environments.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XlsxExport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var s = unescape(encodeURIComponent(str)), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xFF;
    return out;
  }

  function escXml(v) {
    return String(v == null ? '' : v)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function safeStrVal(v) {
    var s = String(v == null ? '' : v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return s;
  }

  function colName(idx) {
    var n = idx + 1, s = '';
    while (n > 0) {
      var r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function safeSheetName(name, fallback) {
    var s = String(name || fallback || 'Sheet1').replace(/[:\\/?*\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
    return (s || 'Sheet1').slice(0, 31);
  }

  // Style indices:
  // 0: default (regular 10pt)
  // 1: main banner title (14pt bold white on #1A3A0D, centered)
  // 2: subtitle banner (10pt bold #1A3A0D on #EEF7E6, centered)
  // 3: section heading (11pt bold #1A3A0D on #D7E7CC, thin green border, left)
  // 4: table header (10pt bold white on #2D5A1B, bordered, centered wrap)
  // 5: body cell left (10pt #111111, bordered, wrap)
  // 6: body cell center (10pt #111111, bordered, centered)
  // 7: body cell bold left (10pt bold #1A3A0D, bordered, wrap)
  // 8: total row label (10pt bold #1A3A0D on #EEF7E6, bordered)
  // 9: total row center (10pt bold #1A3A0D on #EEF7E6, bordered, centered)
  // 10: metadata info bar (9.5pt bold #2D4A1A on #F8FBF6, bordered, left wrap)
  var STYLES_XML = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="5">',
    '  <font><sz val="10"/><color rgb="FF111111"/><name val="Calibri"/></font>',
    '  <font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '  <font><b/><sz val="10"/><color rgb="FF1A3A0D"/><name val="Calibri"/></font>',
    '  <font><b/><sz val="11"/><color rgb="FF1A3A0D"/><name val="Calibri"/></font>',
    '  <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>',
    '</fonts>',
    '<fills count="6">',
    '  <fill><patternFill patternType="none"/></fill>',
    '  <fill><patternFill patternType="gray125"/></fill>',
    '  <fill><patternFill patternType="solid"><fgColor rgb="FF1A3A0D"/></patternFill></fill>',
    '  <fill><patternFill patternType="solid"><fgColor rgb="FFEEF7E6"/></patternFill></fill>',
    '  <fill><patternFill patternType="solid"><fgColor rgb="FFD7E7CC"/></patternFill></fill>',
    '  <fill><patternFill patternType="solid"><fgColor rgb="FF2D5A1B"/></patternFill></fill>',
    '</fills>',
    '<borders count="3">',
    '  <border><left/><right/><top/><bottom/><diagonal/></border>',
    '  <border><left style="thin"><color rgb="FF8FA883"/></left><right style="thin"><color rgb="FF8FA883"/></right><top style="thin"><color rgb="FF8FA883"/></top><bottom style="thin"><color rgb="FF8FA883"/></bottom><diagonal/></border>',
    '  <border><left style="thin"><color rgb="FF8FA883"/></left><right style="thin"><color rgb="FF8FA883"/></right><top style="medium"><color rgb="FF2D5A1B"/></top><bottom style="medium"><color rgb="FF2D5A1B"/></bottom><diagonal/></border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="11">',
    '  <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '  <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="4" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="2" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="2" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '  <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '<dxfs count="0"/>',
    '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>',
    '</styleSheet>'
  ].join('\n');

  function buildSheetXml(spec) {
    var rows = spec.rows || [];
    var colWidths = spec.colWidths || [];
    var merges = spec.merges || [];
    var orientation = spec.orientation === 'portrait' ? 'portrait' : 'landscape';

    // Ensure every merged region has cell placeholders so borders & fills render properly across merged cells
    var extraStyles = {};
    var maxCol = colWidths.length;
    rows.forEach(function (r) { if (r && r.cells && r.cells.length > maxCol) maxCol = r.cells.length; });
    merges.forEach(function (m) {
      if (m.c2 + 1 > maxCol) maxCol = m.c2 + 1;
      var topRow = rows[m.r1];
      var baseCell = topRow && topRow.cells ? topRow.cells[m.c1] : null;
      var st = baseCell && typeof baseCell === 'object' ? (baseCell.s || 0) : 0;
      for (var r = m.r1; r <= m.r2; r++) {
        for (var c = m.c1; c <= m.c2; c++) {
          if (r === m.r1 && c === m.c1) continue;
          extraStyles[r + ':' + c] = st;
        }
      }
    });

    var maxRow = Math.max(1, rows.length);
    var dimRef = 'A1:' + colName(Math.max(0, maxCol - 1)) + maxRow;

    var colsXml = '';
    if (colWidths.length) {
      colsXml = '<cols>' + colWidths.map(function (w, i) {
        return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + Number(w || 14) + '" customWidth="1"/>';
      }).join('') + '</cols>';
    }

    var rowXml = [];
    for (var rIdx = 0; rIdx < rows.length; rIdx++) {
      var rObj = rows[rIdx] || { cells: [] };
      var cells = rObj.cells || [];
      var rowAttr = 'r="' + (rIdx + 1) + '"';
      if (rObj.height) rowAttr += ' ht="' + Number(rObj.height) + '" customHeight="1"';

      var rowLimit = Math.max(cells.length, maxCol);
      var cellXml = [];
      for (var cIdx = 0; cIdx < rowLimit; cIdx++) {
        var raw = cells[cIdx];
        var fillStyle = extraStyles[rIdx + ':' + cIdx];
        if (raw === undefined && fillStyle === undefined) continue;

        var val = (raw && typeof raw === 'object') ? raw.v : raw;
        var stId = (raw && typeof raw === 'object' && raw.s != null) ? raw.s : (fillStyle != null ? fillStyle : 0);
        var ref = colName(cIdx) + (rIdx + 1);
        var sAttr = stId ? ' s="' + stId + '"' : '';

        if (val === undefined || val === null || val === '') {
          cellXml.push('<c r="' + ref + '"' + sAttr + '/>');
        } else if (typeof val === 'number' && isFinite(val)) {
          cellXml.push('<c r="' + ref + '"' + sAttr + ' t="n"><v>' + val + '</v></c>');
        } else {
          cellXml.push('<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + escXml(safeStrVal(val)) + '</t></is></c>');
        }
      }
      if (cellXml.length || rObj.height) {
        rowXml.push('<row ' + rowAttr + '>' + cellXml.join('') + '</row>');
      }
    }

    var mergeXml = '';
    if (merges.length) {
      mergeXml = '<mergeCells count="' + merges.length + '">' + merges.map(function (m) {
        return '<mergeCell ref="' + colName(m.c1) + (m.r1 + 1) + ':' + colName(m.c2) + (m.r2 + 1) + '"/>';
      }).join('') + '</mergeCells>';
    }

    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '<dimension ref="' + dimRef + '"/>',
      '<sheetViews><sheetView workbookViewId="0"/></sheetViews>',
      '<sheetFormatPr defaultRowHeight="19"/>',
      colsXml,
      '<sheetData>' + rowXml.join('') + '</sheetData>',
      mergeXml,
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>',
      '<pageSetup paperSize="9" orientation="' + orientation + '"/>',
      '</worksheet>'
    ].join('');
  }

  function makeZip(entries) {
    var files = [], central = [], offset = 0;
    function u16(v) { return [v & 0xFF, (v >>> 8) & 0xFF]; }
    function u32(v) { return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]; }

    entries.forEach(function (e) {
      var nameB = utf8(e.name);
      var dataB = typeof e.data === 'string' ? utf8(e.data) : e.data;
      var crc = crc32(dataB), sz = dataB.length;

      var lh = new Uint8Array([].concat(
        [0x50, 0x4B, 0x03, 0x04],
        u16(20), u16(0x0800), u16(0),
        u16(0), u16(0x5421),
        u32(crc), u32(sz), u32(sz),
        u16(nameB.length), u16(0)
      ));
      files.push(lh, nameB, dataB);

      var ch = new Uint8Array([].concat(
        [0x50, 0x4B, 0x01, 0x02],
        u16(20), u16(20), u16(0x0800), u16(0),
        u16(0), u16(0x5421),
        u32(crc), u32(sz), u32(sz),
        u16(nameB.length), u16(0), u16(0), u16(0), u16(0),
        u32(0), u32(offset)
      ));
      central.push(ch, nameB);
      offset += lh.length + nameB.length + sz;
    });

    var cdSize = central.reduce(function (s, b) { return s + b.length; }, 0);
    var eocd = new Uint8Array([].concat(
      [0x50, 0x4B, 0x05, 0x06],
      u16(0), u16(0),
      u16(entries.length), u16(entries.length),
      u32(cdSize), u32(offset), u16(0)
    ));

    var all = files.concat(central, [eocd]);
    var total = all.reduce(function (s, b) { return s + b.length; }, 0);
    var out = new Uint8Array(total), pos = 0;
    all.forEach(function (b) { out.set(b, pos); pos += b.length; });
    return out;
  }

  function buildWorkbook(sheets) {
    sheets = Array.isArray(sheets) && sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }];
    var overrides = sheets.map(function (_, i) {
      return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    }).join('');
    var contentTypes = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      overrides,
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
      '</Types>'
    ].join('');

    var rootRels = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
      '</Relationships>'
    ].join('');

    var wbRels = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
      sheets.map(function (_, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join(''),
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
      '</Relationships>'
    ].join('');

    var wbXml = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<sheets>',
      sheets.map(function (sh, i) {
        return '<sheet name="' + escXml(safeSheetName(sh.name, 'Sheet' + (i + 1))) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join(''),
      '</sheets></workbook>'
    ].join('');

    var zipEntries = [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
      { name: 'xl/workbook.xml', data: wbXml },
      { name: 'xl/styles.xml', data: STYLES_XML }
    ];
    sheets.forEach(function (sh, i) {
      zipEntries.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: buildSheetXml(sh) });
    });

    return makeZip(zipEntries);
  }

  return { buildWorkbook: buildWorkbook, colName: colName, crc32: crc32 };
});
