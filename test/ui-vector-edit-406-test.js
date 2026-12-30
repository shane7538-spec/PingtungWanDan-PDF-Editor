/* #406 既有向量線條編輯真實滑鼠／鍵盤 UI 回歸測試：
   1. CAD 縮放 CTM (0.05) 原始線寬 20 → 有效線寬 1pt，一般選取工具點選不變粗藍線
   2. 一般選取工具直接拖曳移動向量線條，原位置遮蓋無殘留、新位置出現線條
   3. 左側改色為紅色 → 預覽直接顯示紅色；點空白取消選取後仍維持移動後紅線
   4. 匯出 PDF 存檔重開解析：新座標與顏色正確（無 CTM 二次縮放）
   5. 點選已移動線條按 Delete 鍵：清除選取並遮除原線
   執行：xvfb-run -a npx electron --no-sandbox test/ui-vector-edit-406-test.js */
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const PDFLib = require('@cantoo/pdf-lib');
const V8Core = require('../src/v8-core.js');
const ROOT = path.join(__dirname, '..');
app.commandLine.appendSwitch('no-sandbox');
app.disableHardwareAcceleration();
let store = { prefs: { uiLanguage: 'zh-Hant' } };
ipcMain.handle('store-get', async () => store);
ipcMain.handle('store-set', async (_e, d) => { store = Object.assign({}, store, d); return store; });
ipcMain.handle('read-font', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/NotoSansTC-Regular.otf'))));
ipcMain.handle('read-icc', async () => new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/sRGB.icc'))));
for (const ch of ['open-pdf','open-files','open-external','save-pdf','save-file','choose-folder',
  'clipboard-read','clipboard-write-text','clipboard-write-image','encrypt-pdf','sign-pdf',
  'office-to-pdf','scanner-list','scanner-scan','verify-signatures','tsa-request','pending-open',
  'app-version','read-file-path','open-image','save-overwrite','save-to-folder','email-document',
  'url-to-pdf','html-to-pdf','ocr-start','ocr-recognize','ocr-cancel','check-update',
  'open-app-folder','watch-folder-start','watch-folder-stop','rust-engine','llm-chat','llm-test',
  'model-search','model-files','model-download','model-cancel','model-list','model-start',
  'model-stop','model-status','model-runtime-install','list-printers','print-html','print-pdf',
  'hw-specs','gpu-list','window-control'])
  ipcMain.handle(ch, async () => (ch === 'list-printers' || ch === 'model-list' ? [] : null));

let pass = 0, fail = 0;
const ok = (c, n, d) => { if (c) { pass++; console.log('  ok', n, d || ''); } else { fail++; console.log('  FAIL', n, d || ''); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
setTimeout(() => { console.log(`ui-vector-edit-406: ${pass} pass, ${fail + 1} fail (timeout)`); app.exit(2); }, 90000).unref();

async function makeCadPdf() {
  const doc = await PDFLib.PDFDocument.create();
  const pg = doc.addPage([600, 800]);
  // CAD 縮放 CTM 0.05：頁面座標 (60, 520) -> (260, 520)，原始線寬 20 → 有效線寬 1pt
  const stream = 'q 0.05 0 0 0.05 10 20 cm 20 w 0 0 1 RG 1000 10000 m 5000 10000 l S Q\n';
  const ref = doc.context.register(doc.context.flateStream(stream));
  pg.node.set(PDFLib.PDFName.of('Contents'), ref);
  return await doc.save();
}

app.whenReady().then(async () => {
  const errors = [];
  try {
    const win = new BrowserWindow({ width: 1400, height: 960, show: true,
      webPreferences: { preload: path.join(ROOT, 'src/preload.js'), contextIsolation: true } });
    win.webContents.on('console-message', (_e, level, msg) => { if (level >= 3) errors.push(msg); });
    await win.loadFile(path.join(ROOT, 'src/renderer/index.html'));
    await sleep(1600);
    const js = s => win.webContents.executeJavaScript(s, true);
    const pdfPt = (px, py) => js(`(()=>{
      const ov=document.getElementById('overlay').getBoundingClientRect();
      const [vx,vy]=window.AppBridge.pdfToView(${px},${py});
      return {x:Math.round(ov.left+vx),y:Math.round(ov.top+vy)};
    })()`);
    const clickAt = async (x, y) => {
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, buttons: 1 });
      await sleep(70);
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, buttons: 0 });
      await sleep(400);
    };
    const drag = async (x1, y1, x2, y2) => {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: x1, y: y1 });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: x1, y: y1, button: 'left', clickCount: 1, buttons: 1 });
      await sleep(60);
      for (let i = 1; i <= 5; i++) {
        win.webContents.sendInputEvent({ type: 'mouseMove',
          x: Math.round(x1 + (x2 - x1) * i / 5), y: Math.round(y1 + (y2 - y1) * i / 5), buttons: 1 });
        await sleep(40);
      }
      win.webContents.sendInputEvent({ type: 'mouseUp', x: x2, y: y2, button: 'left', clickCount: 1, buttons: 0 });
      await sleep(350);
    };
    const overlayPx = (px, py) => js(`(()=>{
      const c=document.getElementById('overlay'); const ctx=c.getContext('2d');
      const dpr=c.width/c.clientWidth;
      const [vx,vy]=window.AppBridge.pdfToView(${px},${py});
      const d=ctx.getImageData(Math.round(vx*dpr),Math.round(vy*dpr),1,1).data;
      return [d[0],d[1],d[2],d[3]];
    })()`);

    const bytes = await makeCadPdf();
    await js(`window.__cad = new Uint8Array(${JSON.stringify(Array.from(bytes))})`);
    await js(`window.AppBridge.openDocument('cad-406.pdf', window.__cad, null, false)`);
    await sleep(1400);
    await js(`window.AppBridge.setTool('select')`);
    await sleep(200);

    // 1. 一般選取工具點選 CAD 線條 (160, 520)
    const pLine = await pdfPt(160, 520);
    await clickAt(pLine.x, pLine.y);
    const sel1 = await js(`(()=>{
      const sv=window.AppBridge.selectedVector;
      const lwIn=document.getElementById('v8-sh-lw');
      return sv ? { idx: sv.shape.index, lw: sv.shape.lineWidth, inputVal: lwIn ? lwIn.value : '' } : null;
    })()`);
    ok(sel1 && sel1.idx === 0 && Math.abs(sel1.lw - 1) < 0.05,
      '#406 一般選取工具選中 CAD 線條且有效線寬為 1pt（非原始 20）', JSON.stringify(sel1));
    // 距離線條 8pt 處不應被粗藍線蓋到（20pt 粗藍線會蓋住 +-10pt）
    const offPx = await overlayPx(160, 528);
    ok(offPx[3] === 0, '#406 選取預覽不畫粗藍線（離線 8pt 處透明）', offPx.join(','));

    // 2. 一般選取工具直接拖曳線條往下 60pt (y: 520 -> 460)
    const pDest = await pdfPt(160, 460);
    await drag(pLine.x, pLine.y, pDest.x, pDest.y);
    const editAfterDrag = await js(`JSON.stringify(window.AppBridge.pages[0].vectorEdits)`);
    const editsArr = JSON.parse(editAfterDrag || '[]');
    ok(editsArr.length === 1 && Math.abs(editsArr[0].dy + 60) < 8,
      '#406 一般選取工具可直接拖曳移動向量線條', editAfterDrag);

    // 3. 原位置被背景色遮蓋（無殘留）
    const origMaskPx = await overlayPx(160, 520);
    ok(origMaskPx[3] > 200 && origMaskPx[0] > 230 && origMaskPx[1] > 230 && origMaskPx[2] > 230,
      '#406 移走後原路徑位置遮蓋為背景色（無殘留）', origMaskPx.join(','));

    // 4. 左側改色為紅色 (#ff0000) 與粗細 3pt，並點空白取消選取
    await js(`(()=>{
      const s=document.getElementById('v8-sh-stroke'); s.value='#ff0000'; s.dispatchEvent(new Event('change'));
      const w=document.getElementById('v8-sh-lw'); w.value='3'; w.dispatchEvent(new Event('change'));
    })()`);
    await sleep(300);
    const pEmpty = await pdfPt(450, 600);
    await clickAt(pEmpty.x, pEmpty.y);
    const deselected = await js(`window.AppBridge.selectedVector === null`);
    ok(deselected, '#406 點空白處取消選取');
    const newY = 520 + editsArr[0].dy;
    const newPx = await overlayPx(160, newY);
    ok(newPx[3] > 180 && newPx[0] > 180 && newPx[2] < 80,
      '#406 取消選取後仍持久顯示移動後的紅色新線', newPx.join(','));

    // 5. 匯出 PDF 並重新解析驗證底層改寫無二次縮放
    const outArr = await js(`(async()=>{const b=await window.AppBridge.buildOutput();return Array.from(b);})()`);
    const loaded = await PDFLib.PDFDocument.load(new Uint8Array(outArr));
    const page0 = loaded.getPage(0);
    const cObj = loaded.context.lookup(page0.node.get(PDFLib.PDFName.of('Contents')));
    const refs = cObj && cObj.asArray ? cObj.asArray() : [cObj];
    let savedStream = '';
    for (const r of refs) {
      const st = loaded.context.lookup(r);
      try { savedStream += new TextDecoder('latin1').decode(PDFLib.decodePDFRawStream(st).decode()) + '\n'; }
      catch (e) { try { savedStream += new TextDecoder('latin1').decode(st.getContents()) + '\n'; } catch (e2) {} }
    }
    const savedShapes = V8Core.parseVectorPaths(savedStream);
    ok(savedShapes.length === 1 && Math.abs(savedShapes[0].bbox[1] - newY) < 2 &&
      Math.abs(savedShapes[0].lineWidth - 3) < 0.1 && savedShapes[0].stroke[0] > 0.9,
      '#406 存檔重開解析：新座標、線寬 3pt、紅色正確無二次縮放',
      JSON.stringify(savedShapes[0] && { bbox: savedShapes[0].bbox, lw: savedShapes[0].lineWidth, stroke: savedShapes[0].stroke }));

    // 6. 點選已移動的新位置並按 Delete 鍵刪除
    const pMoved = await pdfPt(160, newY);
    await clickAt(pMoved.x, pMoved.y);
    const reselected = await js(`!!window.AppBridge.selectedVector`);
    ok(reselected, '#406 可在新位置再次點選已移動的向量線條');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Delete' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Delete' });
    await sleep(300);
    const afterDel = await js(`({sel:window.AppBridge.selectedVector,edits:window.AppBridge.pages[0].vectorEdits})`);
    ok(afterDel.sel === null && afterDel.edits.some(e => e.index === 0 && e.delete),
      '#406 按 Delete 刪除後清除選取並標記真刪除', JSON.stringify(afterDel));

    ok(errors.length === 0, 'console error 0', errors.slice(0, 3).join(' | '));
    console.log(`ui-vector-edit-406: ${pass} pass, ${fail} fail`);
    app.exit(fail ? 1 : 0);
  } catch (e) {
    console.log('TEST ERROR', e && e.message, JSON.stringify(errors));
    app.exit(1);
  }
});
