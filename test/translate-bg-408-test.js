/* #408 翻譯取代／文字編輯底色取樣與透明背景回歸測試：
   1. 黑底白字區域取樣含深色像素（不跳過 r/g/b<40），眾數回傳黑底、字色反白
   2. 淺底黑字區域取樣回淺底、字色為黑
   3. 空白／全透明區域取樣回 null（不硬預設白色）
   4. 匯出 PDF 存檔重開驗證：
      - 原文真刪除成功：preserveBackground + bg:'transparent' + coverBg:'#101010' 不畫底色矩形、文字為白色
      - 原文刪不掉（無對應文字運算子）：只以 coverBg('#101010') 畫緊貼 coverRects，不畫白色矩形、不畫整塊譯文框
      - 取不到底色（coverBg:null）且刪不掉：不硬畫白色矩形 */
'use strict';
const fs = require('fs');
const path = require('path');
const PDFLib = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');
const Core = require('../src/translate-replace-core.js');
const ExportCore = require('../src/export-core.js');
const ROOT = path.join(__dirname, '..');
const fontBytes = fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'));

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass++; console.log('PASS ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
};

function makeRgba(w, h, bgRgb, fgRgb, fgRatio) {
  const buf = new Uint8ClampedArray(w * h * 4);
  const fgRows = Math.floor(h * (fgRatio || 0.2));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = y < fgRows ? fgRgb : bgRgb;
      buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = 255;
    }
  }
  return buf;
}

function decodeContent(loaded, pageIndex) {
  const page = loaded.getPage(pageIndex);
  const contentsObj = loaded.context.lookup(page.node.get(PDFLib.PDFName.of('Contents')));
  const refs = contentsObj && contentsObj.asArray ? contentsObj.asArray() : [contentsObj];
  let out = '';
  for (const ref of refs) {
    const stream = loaded.context.lookup(ref);
    try { out += new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(stream).decode()) + '\n'; }
    catch (e) { try { out += new TextDecoder('latin1').decode(stream.getContents()) + '\n'; } catch (e2) {} }
  }
  return out;
}

(async () => {
  // 1. 黑底白字取樣
  const darkBuf = makeRgba(40, 20, [16, 16, 16], [240, 240, 240], 0.2);
  const darkBg = Core.sampleDominantBg(darkBuf, 40, 20, { step: 1 });
  check('黑底白字取樣眾數為深色（不跳過 <40）', darkBg === '#101010', String(darkBg));
  check('黑底字色反白 #ffffff', Core.contrastTextColor(darkBg) === '#ffffff', Core.contrastTextColor(darkBg));

  // 2. 淺底黑字取樣
  const lightBuf = makeRgba(40, 20, [252, 252, 252], [12, 12, 12], 0.2);
  const lightBg = Core.sampleDominantBg(lightBuf, 40, 20, { step: 1 });
  check('淺底黑字取樣為 #ffffff', lightBg === '#ffffff', String(lightBg));
  check('淺底字色為黑 #000000', Core.contrastTextColor(lightBg) === '#000000', Core.contrastTextColor(lightBg));

  // 3. 全透明無有效像素回 null
  const emptyBuf = new Uint8ClampedArray(20 * 20 * 4);
  check('全透明區取樣回 null（不預設白底）', Core.sampleDominantBg(emptyBuf, 20, 20, { step: 1 }) === null);

  // 4. 靜態檢查：translate-replace.js 與 textedit.js 不再跳過 <40 深色
  const trJs = fs.readFileSync(path.join(ROOT, 'src/renderer/translate-replace.js'), 'utf8');
  const teJs = fs.readFileSync(path.join(ROOT, 'src/renderer/textedit.js'), 'utf8');
  check('translate-replace.js 移除 r < 40 深色跳過', !/r\s*<\s*40\s*&&\s*g\s*<\s*40/.test(trJs));
  check('textedit.js 移除 r < 40 深色跳過', !/r\s*<\s*40\s*&&\s*g\s*<\s*40/.test(teJs));

  // 5. PDF 匯出驗證：真刪除 vs 刪不掉 vs 無取樣底色
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const p = doc.addPage([600, 800]);
  // 黑底區原文（可真刪除）
  p.drawText('Dark Original', { x: 60, y: 700, size: 14, font });
  const srcBytes = await doc.save();

  const anns = [
    // (a) 原文真刪除成功：不應畫任何底色矩形，只畫白色譯文
    {
      type: 'textblock', x: 58, y: 696, w: 180, h: 24,
      text: '深底譯文', size: 14, color: '#ffffff',
      cover: true, bg: 'transparent', coverBg: '#101010', preserveBackground: true,
      coverRects: [{ x: 59, y: 697, w: 92, h: 16 }],
      eraseRect: { x: 58, y: 695, w: 110, h: 20 },
      translatedByAgent: true
    },
    // (b) 原文刪不掉（此座標無原文文字運算子，模擬掃描圖/XObject）：只以 #101010 緊貼畫 coverRects(w=80,h=15)，不畫白塊也不畫整塊(w=240,h=40)
    {
      type: 'textblock', x: 60, y: 500, w: 240, h: 40,
      text: '圖片深底譯文', size: 14, color: '#ffffff',
      cover: true, bg: 'transparent', coverBg: '#101010', preserveBackground: true,
      imageSource: true,
      coverRects: [{ x: 60, y: 510, w: 80, h: 15 }],
      eraseRect: { x: 60, y: 510, w: 80, h: 15 },
      translatedByAgent: true
    },
    // (c) 取不到底色（coverBg:null）且刪不掉：不應硬畫白塊
    {
      type: 'textblock', x: 60, y: 340, w: 190, h: 30,
      text: '無底色取樣譯文', size: 14, color: '#000000',
      cover: true, bg: 'transparent', coverBg: null, preserveBackground: true,
      coverRects: [{ x: 60, y: 345, w: 95, h: 14 }],
      eraseRect: { x: 60, y: 345, w: 95, h: 14 },
      translatedByAgent: true
    }
  ];

  const outBytes = await ExportCore.buildPdf({
    PDFLib, fontkit, fontBytes,
    sources: [srcBytes], sourceFields: [[]],
    pages: [{ src: 0, srcIndex: 0, blank: false, rot: 0, anns }],
    formValues: {}, metadata: {}
  });
  const loaded = await PDFLib.PDFDocument.load(outBytes);
  const content = decodeContent(loaded, 0);

  const V8Core = require('../src/v8-core.js');
  const shapes = V8Core.parseVectorPaths(content).filter(s => s.paint === 'fill' || s.paint === 'fillStroke');
  const near = (a, b, tol) => Math.abs(a - b) <= (tol || 1.5);
  const nearRect = (sh, x, y, w, h) => sh.bbox &&
    near(sh.bbox[0], x) && near(sh.bbox[1], y) && near(sh.bbox[2], w) && near(sh.bbox[3], h);

  // 檢查 (a) 真刪除區(y≈697) 沒有畫填色矩形
  const hasRectAtA = shapes.some(sh => sh.bbox[1] > 680 && sh.bbox[1] < 720);
  check('存檔真刪除成功：無底色矩形（保留原背景）', !hasRectAtA, JSON.stringify(shapes.map(s => s.bbox)));

  // 檢查 (b) 刪不掉區：有緊貼 coverRect (60, 510, 80, 15) 且無整塊譯文大框 (58, 498, 244, 46)
  const tightB = shapes.find(sh => nearRect(sh, 60, 510, 80, 15));
  const oversizedB = shapes.some(sh => nearRect(sh, 58, 498, 244, 46) || (sh.bbox[1] > 490 && sh.bbox[1] < 530 && sh.bbox[2] > 150));
  check('存檔刪不掉（圖片來源）：只畫緊貼 coverRect，不畫整塊譯文框', !!tightB && !oversizedB,
    JSON.stringify(shapes.map(s => ({ bbox: s.bbox, fill: s.fill }))));
  const isDarkB = !!tightB && tightB.fill && tightB.fill.every(v => v < 0.12);
  check('存檔刪不掉：遮蓋色為原深色 #101010（非白塊）', isDarkB, tightB ? JSON.stringify(tightB.fill) : 'none');

  // 檢查 (c) coverBg=null：不應在 y=345 畫任何矩形
  const hasRectAtC = shapes.some(sh => sh.bbox[1] > 320 && sh.bbox[1] < 380);
  check('存檔取不到底色（coverBg=null）：不硬畫白色矩形', !hasRectAtC);

  console.log(`\ntranslate-bg-408-test: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
