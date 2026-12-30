/* 進階 PDF 最佳化核心：支援物件串流壓縮、內嵌圖片降取樣與 JPEG 重壓縮、
   灰階省墨轉換、移除頁面縮圖（/Thumb）與中繼資料（/Info 與 XMP /Metadata），
   並提供最佳化前後體積分析報告。純邏輯，Node 與瀏覽器共用。 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.OptimizeCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function numVal(v) {
    if (!v) return 0;
    if (typeof v.asNumber === 'function') return v.asNumber();
    if (typeof v.numberValue === 'function') return v.numberValue();
    return Number(v) || 0;
  }

  function nameVal(v) {
    if (!v) return '';
    if (typeof v.asString === 'function') return v.asString();
    return String(v);
  }

  function filterNameOf(dict, ctx, PDFName) {
    var f = dict.get(PDFName.of('Filter'));
    if (!f) return '';
    var resolved = ctx.lookup(f) || f;
    if (resolved && typeof resolved.asArray === 'function') {
      var arr = resolved.asArray();
      if (arr.length === 1) return nameVal(ctx.lookup(arr[0]) || arr[0]);
      return arr.map(function (x) { return nameVal(ctx.lookup(x) || x); }).join('+');
    }
    return nameVal(resolved);
  }

  function colorSpaceNameOf(dict, ctx, PDFName) {
    var cs = dict.get(PDFName.of('ColorSpace'));
    if (!cs) return '';
    var resolved = ctx.lookup(cs) || cs;
    if (resolved && typeof resolved.asArray === 'function') {
      var arr = resolved.asArray();
      return arr.length ? nameVal(ctx.lookup(arr[0]) || arr[0]) : '';
    }
    return nameVal(resolved);
  }

  /* 收集文件所有頁面中的唯一內嵌圖片 XObject 資訊 */
  function collectEmbeddedImages(doc, PDFLib) {
    var PDFName = PDFLib.PDFName;
    var ctx = doc.context;
    var seen = new Set();
    var out = [];
    var pageCount = doc.getPageCount();
    for (var pi = 0; pi < pageCount; pi++) {
      var page = doc.getPage(pi);
      var size = page.getSize();
      var res = ctx.lookup(page.node.get(PDFName.of('Resources')));
      if (!res || typeof res.get !== 'function') continue;
      var xobjs = ctx.lookup(res.get(PDFName.of('XObject')));
      if (!xobjs || typeof xobjs.entries !== 'function') continue;
      xobjs.entries().forEach(function (pair) {
        var ref = pair[1];
        var key = ref && ref.objectNumber != null ? (ref.objectNumber + ':' + ref.generationNumber) : null;
        if (!key || seen.has(key)) return;
        var obj = ctx.lookup(ref);
        if (!obj || !obj.dict || typeof obj.getContents !== 'function') return;
        var subtype = nameVal(ctx.lookup(obj.dict.get(PDFName.of('Subtype'))));
        if (subtype !== '/Image') return;
        seen.add(key);
        var w = numVal(ctx.lookup(obj.dict.get(PDFName.of('Width'))));
        var h = numVal(ctx.lookup(obj.dict.get(PDFName.of('Height'))));
        var bpc = numVal(ctx.lookup(obj.dict.get(PDFName.of('BitsPerComponent')))) || 8;
        var hasMask = !!(obj.dict.get(PDFName.of('SMask')) || obj.dict.get(PDFName.of('Mask')) ||
          obj.dict.get(PDFName.of('ImageMask')));
        var hasDecodeParms = !!obj.dict.get(PDFName.of('DecodeParms'));
        var hasCustomDecode = !!obj.dict.get(PDFName.of('Decode'));
        var raw = obj.getContents();
        out.push({
          ref: ref,
          stream: obj,
          pageIndex: pi,
          pageW: size.width,
          pageH: size.height,
          width: w,
          height: h,
          bitsPerComponent: bpc,
          filter: filterNameOf(obj.dict, ctx, PDFName),
          colorSpace: colorSpaceNameOf(obj.dict, ctx, PDFName),
          hasMask: hasMask,
          hasDecodeParms: hasDecodeParms,
          hasCustomDecode: hasCustomDecode,
          rawBytes: raw,
          rawLength: raw ? raw.length : 0
        });
      });
    }
    return out;
  }

  /* 計算目標降取樣尺寸（不放大，僅於超過頁面尺寸 × targetDpi 時縮小） */
  function computeTargetDims(imgW, imgH, pageW, pageH, targetDpi) {
    if (!imgW || !imgH) return { width: imgW, height: imgH, scaled: false };
    var dpi = Math.max(50, Math.min(600, Number(targetDpi) || 150));
    var maxW = Math.max(64, Math.round((pageW / 72) * dpi));
    var maxH = Math.max(64, Math.round((pageH / 72) * dpi));
    if (imgW <= maxW && imgH <= maxH) return { width: imgW, height: imgH, scaled: false };
    var ratio = Math.min(maxW / imgW, maxH / imgH);
    return {
      width: Math.max(1, Math.round(imgW * ratio)),
      height: Math.max(1, Math.round(imgH * ratio)),
      scaled: true
    };
  }

  /* 分析 PDF 體積結構：圖片總大小、頁面縮圖、中繼資料 */
  async function analyzePdfSize(PDFLib, pdfBytes) {
    var u8 = pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || 0);
    var doc = await PDFLib.PDFDocument.load(u8, { ignoreEncryption: true });
    var PDFName = PDFLib.PDFName;
    var imgs = collectEmbeddedImages(doc, PDFLib);
    var imageBytes = 0;
    imgs.forEach(function (im) { imageBytes += im.rawLength; });
    var thumbCount = 0;
    for (var i = 0; i < doc.getPageCount(); i++) {
      if (doc.getPage(i).node.get(PDFName.of('Thumb'))) thumbCount++;
    }
    var hasMetadata = !!(doc.catalog.get(PDFName.of('Metadata')) ||
      doc.getTitle() || doc.getAuthor() || doc.getSubject() || doc.getKeywords());
    return {
      totalBytes: u8.length,
      pageCount: doc.getPageCount(),
      imageCount: imgs.length,
      imageBytes: imageBytes,
      thumbCount: thumbCount,
      hasMetadata: hasMetadata
    };
  }

  /* 執行進階最佳化 */
  async function optimizePdf(params) {
    params = params || {};
    var PDFLib = params.PDFLib;
    var pdfBytes = params.pdfBytes instanceof Uint8Array
      ? params.pdfBytes : new Uint8Array(params.pdfBytes || 0);
    var opts = Object.assign({
      useObjectStreams: true,
      recompressImages: true,
      targetDpi: 150,
      jpegQuality: 0.75,
      grayscale: false,
      stripMetadata: false,
      stripThumbnails: true
    }, params.opts || {});
    var recompressImage = typeof params.recompressImage === 'function' ? params.recompressImage : null;
    var onProgress = typeof params.onProgress === 'function' ? params.onProgress : null;

    var doc = await PDFLib.PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    var PDFName = PDFLib.PDFName;
    var ctx = doc.context;

    var imagesProcessed = 0;
    var imagesShrunk = 0;
    var imageBytesSaved = 0;

    if (opts.recompressImages && recompressImage) {
      var imgs = collectEmbeddedImages(doc, PDFLib);
      for (var i = 0; i < imgs.length; i++) {
        var im = imgs[i];
        if (onProgress) onProgress((i + 1) / Math.max(1, imgs.length), i + 1, imgs.length);
        // 跳過遮罩／透明通道圖片、極小圖示、自訂 Decode 或帶 DecodeParms（如 PNG Predictor）的串流
        if (im.hasMask || im.hasCustomDecode || (im.width <= 32 && im.height <= 32)) continue;
        // 僅處理標準 DCTDecode（JPEG）、FlateDecode（無 Predictor）或未壓縮且 8-bit 圖片
        if (im.bitsPerComponent !== 8) continue;
        if (im.filter && im.filter !== '/DCTDecode' && im.filter !== '/FlateDecode') continue;
        if (im.filter !== '/DCTDecode' && im.hasDecodeParms) continue;
        var tgt = computeTargetDims(im.width, im.height, im.pageW, im.pageH, opts.targetDpi);
        imagesProcessed++;
        var res = null;
        try {
          res = await recompressImage({
            stream: im.stream,
            rawBytes: im.rawBytes,
            filter: im.filter,
            colorSpace: im.colorSpace,
            bitsPerComponent: im.bitsPerComponent,
            width: im.width,
            height: im.height,
            targetW: tgt.width,
            targetH: tgt.height,
            scaled: tgt.scaled,
            quality: Math.max(0.25, Math.min(0.95, Number(opts.jpegQuality) || 0.75)),
            grayscale: !!opts.grayscale
          });
        } catch (e) { res = null; }
        if (!res || !res.jpegBytes || !res.jpegBytes.length) continue;
        // 若未縮圖且未轉灰階，只在真的更小時才替換（絕不讓檔體變大）
        if (!tgt.scaled && !opts.grayscale && res.jpegBytes.length >= im.rawLength) continue;
        if (tgt.scaled && res.jpegBytes.length > im.rawLength * 1.15 && !opts.grayscale) continue;

        var newDict = ctx.obj({
          Type: 'XObject',
          Subtype: 'Image',
          Width: res.width || tgt.width,
          Height: res.height || tgt.height,
          ColorSpace: res.isGrayscale ? 'DeviceGray' : 'DeviceRGB',
          BitsPerComponent: 8,
          Filter: 'DCTDecode',
          Length: res.jpegBytes.length
        });
        var newStream = PDFLib.PDFRawStream.of(newDict, res.jpegBytes);
        ctx.assign(im.ref, newStream);
        imagesShrunk++;
        imageBytesSaved += Math.max(0, im.rawLength - res.jpegBytes.length);
      }
    }

    var thumbsRemoved = 0;
    if (opts.stripThumbnails) {
      for (var p = 0; p < doc.getPageCount(); p++) {
        var pgNode = doc.getPage(p).node;
        if (pgNode.get(PDFName.of('Thumb'))) {
          pgNode.delete(PDFName.of('Thumb'));
          thumbsRemoved++;
        }
      }
    }

    var metadataStripped = false;
    if (opts.stripMetadata) {
      if (doc.catalog.get(PDFName.of('Metadata'))) {
        doc.catalog.delete(PDFName.of('Metadata'));
        metadataStripped = true;
      }
      doc.setTitle('');
      doc.setAuthor('');
      doc.setSubject('');
      doc.setKeywords([]);
      doc.setCreator('');
      doc.setProducer('');
      metadataStripped = true;
    }

    var outBytes = await doc.save({ useObjectStreams: opts.useObjectStreams !== false });
    var beforeBytes = pdfBytes.length;
    var afterBytes = outBytes.length;
    var savedBytes = Math.max(0, beforeBytes - afterBytes);
    var savedPercent = beforeBytes > 0 ? Math.round((savedBytes / beforeBytes) * 1000) / 10 : 0;

    return {
      bytes: outBytes,
      beforeBytes: beforeBytes,
      afterBytes: afterBytes,
      savedBytes: savedBytes,
      savedPercent: savedPercent,
      imagesProcessed: imagesProcessed,
      imagesShrunk: imagesShrunk,
      imageBytesSaved: imageBytesSaved,
      thumbsRemoved: thumbsRemoved,
      metadataStripped: metadataStripped
    };
  }

  return {
    analyzePdfSize: analyzePdfSize,
    collectEmbeddedImages: collectEmbeddedImages,
    computeTargetDims: computeTargetDims,
    optimizePdf: optimizePdf
  };
});
