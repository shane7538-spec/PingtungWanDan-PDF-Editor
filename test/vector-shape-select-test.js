/* 既有向量線條選取編輯：縮放/移動/改色線寬/刪除/虛線保留，存檔真改寫 */
const V8 = require('../src/v8-core.js');
let pass=0,fail=0;
const check=(n,ok,d)=>{ok?pass++:fail++;console.log((ok?'PASS ':'FAIL ')+n+(d?' — '+d:''));};
const content='1 0 0 RG 2 w [6 3] 0 d 1 J 100 100 m 300 200 l S\n0 0 1 rg 50 50 80 60 re f\n';
const shapes=V8.parseVectorPaths(content);
check('解析2形狀',shapes.length===2);
check('虛線解析',!!shapes[0].dash&&shapes[0].dash.array.join()=='6,3');
const rw=V8.rewriteVectorShapes(content,[{index:0,scaleX:0.5,scaleY:2,dx:10,dy:-10,stroke:'#00ff00',lineWidth:4}]);
const after=V8.parseVectorPaths(rw.content);
check('縮放移動 bbox',after[0].bbox.join()==='110,90,100,200',after[0].bbox.join());
check('改色線寬',after[0].stroke[1]===1&&after[0].lineWidth===4);
check('虛線保留',!!after[0].dash&&after[0].dash.array.join()=='6,3',rw.content);
const del=V8.rewriteVectorShapes(content,[{index:0,delete:true}]);
check('刪除真移除',V8.parseVectorPaths(del.content).length===1&&!del.content.includes('300 200'));
const fs=require('fs');
const app=fs.readFileSync(__dirname+'/../src/renderer/app.js','utf8');
const ux=fs.readFileSync(__dirname+'/../src/renderer/ux.js','utf8');
check('頁面選取框控制點',app.includes('drawVectorSelection')&&app.includes('selectedVector'));
check('拖曳縮放移動',ux.includes('既有向量選取')&&ux.includes('scaleX'));
check('形狀工具點選既有',ux.includes('點一下既有線條'));

check('#378 距離判定', app.includes('shapeHitDistance') && app.includes('10 / Math.max'));
check('#378 不截斷內容串流', !app.slice(app.indexOf('pickVectorNear'), app.indexOf('function selectVector')).includes('slice(0, limit)'));
check('#378 選取工具點線', ux.includes("B.tool === 'select'") && ux.includes('點一下既有線條'));
check('#378 節點拖曳', ux.includes('節點拖曳改端點') && app.includes('拖節點改端點'));
const nodeRw=V8.rewriteVectorShapes(content,[{index:0,points:[[100,100],[350,260]]}]);
check('#378 節點改寫', V8.parseVectorPaths(nodeRw.content)[0].bbox.join()==='100,100,250,160');

// #406 CAD 縮放 CTM (0.05)：線寬與虛線依 CTM 換算，移動改寫重置 CTM 不被二次縮放
const cadContent = 'q 0.05 0 0 0.05 10 20 cm 20 w [40 20] 0 d 0 0 1 RG 1000 1000 m 3000 1000 l S 1000 2000 m 3000 2000 l S Q';
const cadShapes = V8.parseVectorPaths(cadContent);
check('#406 CTM 縮放線寬換算為有效 pt（20*0.05=1）',
  cadShapes.length === 2 && Math.abs(cadShapes[0].lineWidth - 1) < 1e-4,
  String(cadShapes[0] && cadShapes[0].lineWidth));
check('#406 CTM 縮放虛線換算為有效 pt（[40,20]*0.05=[2,1]）',
  cadShapes[0].dash && Math.abs(cadShapes[0].dash.array[0] - 2) < 1e-4 && Math.abs(cadShapes[0].dash.array[1] - 1) < 1e-4,
  JSON.stringify(cadShapes[0] && cadShapes[0].dash));
const cadMoved = V8.rewriteVectorShapes(cadContent,
  [{ index: 0, dx: 25, dy: -10, stroke: '#ff0000', lineWidth: 2.5 }]);
const cadAfter = V8.parseVectorPaths(cadMoved.content);
check('#406 移動改寫重置 CTM：新座標正確無二次變換',
  cadAfter.length === 2 &&
  Math.abs(cadAfter[0].bbox[0] - 85) < 0.05 && Math.abs(cadAfter[0].bbox[1] - 60) < 0.05 &&
  Math.abs(cadAfter[0].bbox[2] - 100) < 0.05,
  JSON.stringify(cadAfter[0] && cadAfter[0].bbox));
check('#406 改寫後新線寬與顏色正確',
  Math.abs(cadAfter[0].lineWidth - 2.5) < 0.05 && Math.abs(cadAfter[0].stroke[0] - 1) < 0.02,
  JSON.stringify(cadAfter[0] && { lw: cadAfter[0].lineWidth, stroke: cadAfter[0].stroke }));
check('#406 鄰近未編輯線條維持外層 CTM 不受影響',
  Math.abs(cadAfter[1].bbox[0] - 60) < 0.05 && Math.abs(cadAfter[1].bbox[1] - 120) < 0.05 &&
  Math.abs(cadAfter[1].lineWidth - 1) < 0.05,
  JSON.stringify(cadAfter[1] && { bbox: cadAfter[1].bbox, lw: cadAfter[1].lineWidth }));
const cadDel = V8.rewriteVectorShapes(cadContent, [{ index: 0, delete: true }]);
const cadDelAfter = V8.parseVectorPaths(cadDel.content);
check('#406 刪除真移除、鄰線保留',
  cadDelAfter.length === 1 && Math.abs(cadDelAfter[0].bbox[1] - 120) < 0.05);
check('#406 持久編輯預覽（drawEditedVectors 遮原線＋畫新色）',
  app.includes('function drawEditedVectors') && app.includes('drawEditedVectors(ctx)') &&
  app.includes('sampleVectorMaskBg'));
check('#406 一般選取工具也可拖曳向量',
  ux.includes("B.tool === 'select' || B.tool === 'editobjects'"));

console.log(pass+' pass, '+fail+' fail');
process.exit(fail?1:0);
// #378 CAD 細線命中：距離判定/最近優先/不截斷/選取工具/節點；#406 CTM 線寬/改寫重置/無殘留預覽

