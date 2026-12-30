/* 角度／半徑測量與頁面重新著色單元測試＋PDF 匯出存檔重開驗證 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PDFLib = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const Core2 = require('../src/core2.js');
const V6Core = require('../src/v6-core.js');
const ExportCore = require('../src/export-core.js');
const fontBytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'));

let passed = 0;
function ok(cond, msg) {
  assert.strictEqual(!!cond, true, msg);
  passed++;
}
function near(a, b, eps, msg) {
  ok(Math.abs(a - b) <= eps, (msg || '') + ` (${a} vs ${b})`);
}

(async () => {
  // 1. measureAngle
  near(Core2.measureAngle([100, 0], [0, 0], [0, 100]), 90, 1e-6, 'right angle = 90°');
  near(Core2.measureAngle([100, 0], [0, 0], [100, 100]), 45, 1e-6, '45° angle');
  near(Core2.measureAngle([-50, 0], [0, 0], [50, 0]), 180, 1e-6, 'straight angle = 180°');
  near(Core2.measureAngle([50, 0], [0, 0], [80, 0]), 0, 1e-6, 'zero angle = 0°');
  ok(Core2.measureAngle([0, 0], [0, 0], [50, 0]) === 0, 'degenerate zero-length arm returns 0');

  // 2. measureRadius
  const r1 = Core2.measureRadius([100, 100], [130, 140], 1); // 3-4-5 triangle -> 50 pt
  near(r1.radius, 50, 1e-6, 'radius = 50');
  near(r1.diameter, 100, 1e-6, 'diameter = 100');
  near(r1.circumference, 2 * Math.PI * 50, 1e-4, 'circumference = 2πr');
  near(r1.area, Math.PI * 2500, 1e-3, 'area = πr²');
  const r2 = Core2.measureRadius([0, 0], [10, 0], 0.5);
  near(r2.radius, 5, 1e-6, 'calibrated scale applied to radius');
  near(r2.diameter, 10, 1e-6, 'calibrated scale applied to diameter');

  // 3. recolorRgba
  // 2 pixels: [0] dark ink (20,20,20), [1] light gray scan bg (220,220,220)
  const src = new Uint8ClampedArray([20, 20, 20, 255, 220, 220, 220, 255]);
  const bw = V6Core.recolorRgba(src, 2, 1, 'bw-ink');
  ok(bw[0] === 0 && bw[1] === 0 && bw[2] === 0, 'bw-ink keeps dark text pure black');
  ok(bw[4] === 255 && bw[5] === 255 && bw[6] === 255, 'bw-ink cleans light gray background to pure white');

  const inv = V6Core.recolorRgba(src, 2, 1, 'invert');
  ok(inv[0] === 235 && inv[4] === 35, 'invert flips pixel channels');

  const sep = V6Core.recolorRgba(src, 2, 1, 'sepia');
  ok(sep[4] > sep[5] && sep[5] > sep[6] && sep[4] > 200, 'sepia maps background to warm cream');

  const cust = V6Core.recolorRgba(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1, 'custom', {
    fg: '#102030', bg: '#f0e0d0'
  });
  ok(cust[0] === 0x10 && cust[1] === 0x20 && cust[2] === 0x30, 'custom maps black to fg hex');
  ok(cust[4] === 0xf0 && cust[5] === 0xe0 && cust[6] === 0xd0, 'custom maps white to bg hex');

  // 4. PDF 匯出存檔重開底層驗證（含角度圓弧與半徑圓周）
  const baseDoc = await PDFLib.PDFDocument.create();
  baseDoc.addPage([600, 800]);
  const baseBytes = await baseDoc.save();
  const outBytes = await ExportCore.buildPdf({
    PDFLib, fontkit, fontBytes,
    sources: [baseBytes],
    pages: [{
      src: 0, srcIndex: 0, blank: false, rot: 0,
      anns: [
        { type: 'measure', measureKind: 'measureAngle', points: [[200, 500], [100, 500], [100, 600]],
          closed: false, text: '角度 90.0°', color: '#d32f2f', lineWidth: 2 },
        { type: 'measure', measureKind: 'measureRadius', points: [[350, 400], [400, 400]],
          closed: false, text: '半徑 50.0 / 直徑 100.0 pt', color: '#1565c0', lineWidth: 2 }
      ]
    }]
  });
  const reopened = await PDFLib.PDFDocument.load(outBytes);
  ok(reopened.getPageCount() === 1, 'reopened PDF with angle/radius measures has 1 page');
  // 驗證內容串流確實寫入圓周 Bézier 曲線 (c) 與線段 (m/l) 及文字 (Tj)
  const pgNode = reopened.getPage(0).node;
  const contents = pgNode.get(PDFLib.PDFName.of('Contents'));
  const streams = [];
  const resolved = reopened.context.lookup(contents);
  if (resolved && typeof resolved.asArray === 'function') {
    resolved.asArray().forEach(r => {
      const st = reopened.context.lookup(r);
      if (st) streams.push(Buffer.from(PDFLib.decodePDFRawStream(st).decode()).toString('latin1'));
    });
  } else if (resolved) {
    streams.push(Buffer.from(PDFLib.decodePDFRawStream(resolved).decode()).toString('latin1'));
  }
  const allStream = streams.join('\n');
  ok(/\bc\b/.test(allStream), 'exported measureRadius drew circle Bézier curves in PDF stream');
  ok((allStream.match(/\bS\b/g) || []).length >= 18, 'exported measureAngle drew arm + 16 arc strokes in PDF stream');
  ok(/\bTj\b/.test(allStream), 'exported measure labels written as PDF text');

  console.log(`measure-recolor-test: ${passed} passed, 0 failed`);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
