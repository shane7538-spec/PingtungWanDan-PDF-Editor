/* 進階 PDF 最佳化測試：體積分析、圖片降取樣與重壓縮、SMask 保留、
   /Thumb 與 metadata 移除、不膨脹保護，以及存檔重開底層驗證。 */
'use strict';
const assert = require('assert');
const zlib = require('zlib');
const PDFLib = require('pdf-lib');
const OptimizeCore = require('../src/optimize-core.js');

let passed = 0;
function ok(cond, msg) {
  assert.strictEqual(!!cond, true, msg);
  passed++;
}

function makeFakeJpeg(len) {
  // 合法 SOI (FF D8) + APP0 + EOI (FF D9) 最小結構，供底層 PDFRawStream 儲存重開驗證
  const n = Math.max(16, len);
  const b = Buffer.alloc(n, 0x42);
  b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0;
  b[n - 2] = 0xff; b[n - 1] = 0xd9;
  return new Uint8Array(b);
}

async function buildSamplePdf() {
  const doc = await PDFLib.PDFDocument.create();
  doc.setTitle('機密測試報告');
  doc.setAuthor('Tester');
  doc.setSubject('Optimization Audit');
  doc.setKeywords(['pdf', 'optimize']);
  const page = doc.addPage([595, 842]); // A4 ~ 8.26" x 11.69"
  const ctx = doc.context;

  // 1) 1600x1200 FlateDecode RGB 大圖（含漸層雜訊，壓縮後仍數百 KB）
  const w1 = 1600, h1 = 1200;
  const raw1 = Buffer.alloc(w1 * h1 * 3);
  for (let i = 0; i < raw1.length; i++) raw1[i] = (i * 37 + (i >> 7)) & 0xff;
  const flate1 = zlib.deflateSync(raw1);
  const img1Dict = ctx.obj({
    Type: 'XObject', Subtype: 'Image', Width: w1, Height: h1,
    ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode', Length: flate1.length
  });
  const img1Ref = ctx.register(PDFLib.PDFRawStream.of(img1Dict, new Uint8Array(flate1)));

  // 2) 含 SMask 透明遮罩的圖片（必須跳過，不能破壞透明）
  const smaskRaw = zlib.deflateSync(Buffer.alloc(200 * 200, 128));
  const smaskRef = ctx.register(PDFLib.PDFRawStream.of(ctx.obj({
    Type: 'XObject', Subtype: 'Image', Width: 200, Height: 200,
    ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode', Length: smaskRaw.length
  }), new Uint8Array(smaskRaw)));
  const img2Raw = zlib.deflateSync(Buffer.alloc(200 * 200 * 3, 200));
  const img2Ref = ctx.register(PDFLib.PDFRawStream.of(ctx.obj({
    Type: 'XObject', Subtype: 'Image', Width: 200, Height: 200,
    ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode',
    SMask: smaskRef, Length: img2Raw.length
  }), new Uint8Array(img2Raw)));

  // 掛到頁面 Resources /XObject
  const xobjDict = ctx.obj({ Im1: img1Ref, Im2: img2Ref });
  const resDict = ctx.obj({ XObject: xobjDict });
  page.node.set(PDFLib.PDFName.of('Resources'), resDict);

  // 3) 頁面縮圖 /Thumb
  const thumbData = new Uint8Array(2048).fill(0xaa);
  const thumbRef = ctx.register(PDFLib.PDFRawStream.of(ctx.obj({
    Type: 'XObject', Subtype: 'Image', Width: 64, Height: 64,
    ColorSpace: 'DeviceGray', BitsPerComponent: 8, Length: thumbData.length
  }), thumbData));
  page.node.set(PDFLib.PDFName.of('Thumb'), thumbRef);

  return doc.save({ useObjectStreams: false });
}

(async () => {
  // 1. computeTargetDims
  const d1 = OptimizeCore.computeTargetDims(2400, 3200, 595, 842, 150);
  ok(d1.scaled === true, 'high-res image should be downsampled');
  ok(d1.width <= Math.round((595 / 72) * 150) && d1.height <= Math.round((842 / 72) * 150),
    'downsampled dims stay within target DPI bounds');

  const d2 = OptimizeCore.computeTargetDims(600, 800, 595, 842, 150);
  ok(d2.scaled === false && d2.width === 600 && d2.height === 800,
    'smaller image must never be upscaled');

  // 2. analyzePdfSize
  const sampleBytes = await buildSamplePdf();
  const report = await OptimizeCore.analyzePdfSize(PDFLib, sampleBytes);
  ok(report.pageCount === 1, 'analyzePdfSize pageCount=1');
  ok(report.imageCount === 2, 'analyzePdfSize detects 2 page XObject images');
  ok(report.thumbCount === 1, 'analyzePdfSize detects 1 /Thumb');
  ok(report.hasMetadata === true, 'analyzePdfSize detects metadata');
  ok(report.imageBytes > 50000, 'analyzePdfSize sums raw image bytes');

  // 3. optimizePdf 完整流程 + 存檔重開驗證
  const seenCalls = [];
  const opt = await OptimizeCore.optimizePdf({
    PDFLib,
    pdfBytes: sampleBytes,
    opts: {
      useObjectStreams: true,
      recompressImages: true,
      targetDpi: 100,
      jpegQuality: 0.72,
      grayscale: false,
      stripMetadata: true,
      stripThumbnails: true
    },
    recompressImage: async (info) => {
      seenCalls.push(info);
      return {
        jpegBytes: makeFakeJpeg(4096),
        width: info.targetW,
        height: info.targetH,
        isGrayscale: false
      };
    }
  });

  ok(seenCalls.length === 1, 'only non-SMask image passed to recompressImage');
  ok(seenCalls[0].width === 1600 && seenCalls[0].height === 1200, 'recompressImage received Im1');
  ok(seenCalls[0].scaled === true && seenCalls[0].targetW < 1600, 'Im1 downsampled for 100 DPI');
  ok(opt.imagesShrunk === 1, 'imagesShrunk === 1');
  ok(opt.thumbsRemoved === 1, 'thumbsRemoved === 1');
  ok(opt.metadataStripped === true, 'metadataStripped === true');
  ok(opt.afterBytes < opt.beforeBytes && opt.savedPercent > 50,
    'optimized PDF is significantly smaller than original');

  // 存檔後重開底層驗證
  const reopened = await PDFLib.PDFDocument.load(opt.bytes);
  ok(reopened.getPageCount() === 1, 'reopened optimized PDF has 1 page');
  ok(!reopened.getPage(0).node.get(PDFLib.PDFName.of('Thumb')), 'reopened PDF has no /Thumb');
  ok(!reopened.getTitle() && !reopened.getAuthor(), 'reopened PDF metadata cleared');

  const reopenedImgs = OptimizeCore.collectEmbeddedImages(reopened, PDFLib);
  ok(reopenedImgs.length === 2, 'reopened PDF still has both images');
  const mainImg = reopenedImgs.find(im => !im.hasMask);
  const maskImg = reopenedImgs.find(im => im.hasMask);
  ok(mainImg && mainImg.filter === '/DCTDecode', 'main image rewritten as /DCTDecode');
  ok(mainImg.width === seenCalls[0].targetW && mainImg.height === seenCalls[0].targetH,
    'main image dimensions updated in PDF stream dict');
  ok(mainImg.rawLength === 4096, 'main image stream bytes replaced');
  ok(maskImg && maskImg.filter === '/FlateDecode' && maskImg.width === 200,
    'SMask image preserved untouched');

  // 4. 不膨脹保護：未縮圖且重壓後更大時，不應替換
  const noBloat = await OptimizeCore.optimizePdf({
    PDFLib,
    pdfBytes: sampleBytes,
    opts: {
      useObjectStreams: true,
      recompressImages: true,
      targetDpi: 300, // 1600x1200 在 300 DPI 下不縮圖
      jpegQuality: 0.95,
      grayscale: false,
      stripMetadata: false,
      stripThumbnails: false
    },
    recompressImage: async (info) => ({
      jpegBytes: makeFakeJpeg(info.rawLength + 50000),
      width: info.width,
      height: info.height,
      isGrayscale: false
    })
  });
  ok(noBloat.imagesShrunk === 0, 'never-bloat guard skips larger recompressed output');

  // 5. /DecodeParms（PNG Predictor）與自訂 /Decode 陣列必須跳過，避免壓壞影像
  const predDoc = await PDFLib.PDFDocument.create();
  const predPage = predDoc.addPage([595, 842]);
  const predCtx = predDoc.context;
  const predRaw = new Uint8Array(400 * 300 * 3 + 300);
  const predStream = PDFLib.PDFRawStream.of(predCtx.obj({
    Type: 'XObject', Subtype: 'Image', Width: 400, Height: 300,
    ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode',
    DecodeParms: predCtx.obj({ Predictor: 12, Colors: 3, BitsPerComponent: 8, Columns: 400 }),
    Length: predRaw.length
  }), predRaw);
  const decStream = PDFLib.PDFRawStream.of(predCtx.obj({
    Type: 'XObject', Subtype: 'Image', Width: 400, Height: 300,
    ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode',
    Decode: [1, 0, 1, 0, 1, 0],
    Length: 5000
  }), makeFakeJpeg(5000));
  const predRef = predCtx.register(predStream);
  const decRef = predCtx.register(decStream);
  predPage.node.set(PDFLib.PDFName.of('Resources'), predCtx.obj({
    XObject: predCtx.obj({ ImPred: predRef, ImDec: decRef })
  }));
  const predBytes = await predDoc.save({ useObjectStreams: false });
  let predCalls = 0;
  await OptimizeCore.optimizePdf({
    PDFLib, pdfBytes: predBytes,
    opts: { recompressImages: true, targetDpi: 72, jpegQuality: 0.7 },
    recompressImage: async () => { predCalls++; return { jpegBytes: makeFakeJpeg(100), width: 100, height: 75 }; }
  });
  ok(predCalls === 0, 'images with /DecodeParms (PNG Predictor) or custom /Decode are skipped safely');

  console.log(`optimize-pdf-test: ${passed} passed, 0 failed`);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
