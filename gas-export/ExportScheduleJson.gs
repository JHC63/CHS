/**
 * ============================================================
 * 嘉義車長（A/B/C 組）公開班表 JSON 一鍵匯出腳本
 * ------------------------------------------------------------
 * 隱私設計：
 *   - 本腳本「絕不讀取 Staff 工作表」，輸出檔完全不含任何員工姓名或個資。
 *   - 僅讀取 Schedule（篩選 A/B/C 組）、Schedule_S（篩選 A/B/C 組）與 Station。
 *   - 使用 getDisplayValues() 保留時間文字與車站代碼／班號前導零。
 *
 * 安裝方式：
 *   1. 開啟班表 Google Sheet → 上方選單「擴充功能 → Apps Script」
 *   2. 新增一個指令碼檔（例如 ExportScheduleJson.gs），貼上本檔全部內容並儲存
 *   3. 重新整理 Google Sheet，上方選單即出現「📤 公開班表匯出」
 *   4. 改點後點「匯出嘉義 A/B/C 公開班表 JSON」→ 下載 schedule.json
 *   5. 將 schedule.json 覆蓋到 GitHub Repo（CHS）的 public/data/schedule.json
 *      Commit 後 Cloudflare Pages 約 20 秒內自動重新部署上線！
 * ============================================================
 */

var ALLOWED_GROUPS = ['A', 'B', 'C'];
var DEFAULT_CYCLE_LENGTH = { A: 47, B: 47, C: 20 };

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('📤 公開班表匯出')
    .addItem('匯出嘉義 A/B/C 公開班表 JSON', 'exportChiayiPublicScheduleJson')
    .addToUi();
}

function exportChiayiPublicScheduleJson() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var lastEffective = props.getProperty('LAST_EFFECTIVE_DATE') || '2026-07-01';

  var promptRes = ui.prompt(
    '匯出公開班表 JSON（無個資）',
    '請輸入這份班表的「生效日」（格式 YYYY-MM-DD，例如 2026-07-01）：\n\n' +
    '※ 網頁版將鎖定此日期（含）以後才可設定基準日與查詢；改點時請填入新改點生效日。',
    ui.ButtonSet.OK_CANCEL
  );
  if (promptRes.getSelectedButton() !== ui.Button.OK) return;

  var effectiveDate = String(promptRes.getResponseText() || lastEffective).trim().replace(/\//g, '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) {
    ui.alert('❌ 生效日格式錯誤，請輸入 YYYY-MM-DD（例如 2026-07-01）。');
    return;
  }

  try {
    var data = buildPublicSchedulePayload_(effectiveDate);
    props.setProperty('LAST_EFFECTIVE_DATE', effectiveDate);
    showDownloadModal_(data);
  } catch (err) {
    ui.alert('❌ 匯出失敗：\n\n' + (err && err.message ? err.message : String(err)));
  }
}

function buildPublicSchedulePayload_(effectiveDate) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var scheduleSheet = ss.getSheetByName('Schedule');
  var scheduleSSheet = ss.getSheetByName('Schedule_S');
  var stationSheet = ss.getSheetByName('Station');

  if (!scheduleSSheet) throw new Error('找不到 Schedule_S 工作表。');

  // 1. 讀取 Schedule（僅取 A / B / C 組）
  var scheduleRows = [];
  if (scheduleSheet) {
    var rawSch = scheduleSheet.getDataRange().getDisplayValues();
    if (rawSch.length > 1) {
      var schHeader = rawSch[0].map(function (h) { return String(h || '').trim().toUpperCase(); });
      var cGrp = schHeader.indexOf('GROUP') >= 0 ? schHeader.indexOf('GROUP') : 0;
      var cIdx = schHeader.indexOf('INDEX') >= 0 ? schHeader.indexOf('INDEX') : 1;
      var cNum = schHeader.indexOf('NUMBER') >= 0 ? schHeader.indexOf('NUMBER') : 2;
      var cTrn = schHeader.indexOf('TRAIN') >= 0 ? schHeader.indexOf('TRAIN') : 3;
      var cOn  = schHeader.indexOf('ON') >= 0 ? schHeader.indexOf('ON') : 4;
      var cOff = schHeader.indexOf('OFF') >= 0 ? schHeader.indexOf('OFF') : 5;

      for (var i = 1; i < rawSch.length; i++) {
        var r = rawSch[i];
        var grp = String(r[cGrp] || '').trim().toUpperCase();
        var idx = parseInt(String(r[cIdx] || '').trim(), 10);
        if (ALLOWED_GROUPS.indexOf(grp) === -1 || isNaN(idx)) continue;
        scheduleRows.push({
          group: grp,
          index: idx,
          number: String(r[cNum] || '').trim(),
          train: String(r[cTrn] || '').trim(),
          on: String(r[cOn] || '').trim(),
          off: String(r[cOff] || '').trim()
        });
      }
    }
  }

  // 2. 讀取 Schedule_S（動態表頭，僅取 A / B / C 組）
  var rawS = scheduleSSheet.getDataRange().getDisplayValues();
  if (rawS.length < 2) throw new Error('Schedule_S 工作表沒有資料。');
  var sHeader = rawS[0].map(function (h) { return String(h || '').trim().toUpperCase(); });
  var col = {};
  sHeader.forEach(function (h, idx) { if (h && col[h] === undefined) col[h] = idx; });

  var required = ['NUMBER', 'TRAIN', 'S_TIME', 'A_TIME', 'GROUP', 'INDEX'];
  var missing = required.filter(function (k) { return col[k] === undefined; });
  if (missing.length) {
    throw new Error('Schedule_S 缺少必要表頭欄位：' + missing.join('、'));
  }

  var scheduleSRows = [];
  var maxIndexByGroup = {};
  for (var j = 1; j < rawS.length; j++) {
    var row = rawS[j];
    var sGrp = String(row[col.GROUP] || '').trim().toUpperCase();
    var sIdx = parseInt(String(row[col.INDEX] || '').trim(), 10);
    var sNum = String(row[col.NUMBER] || '').trim();
    if (ALLOWED_GROUPS.indexOf(sGrp) === -1 || isNaN(sIdx) || !sNum) continue;

    if (!maxIndexByGroup[sGrp] || sIdx > maxIndexByGroup[sGrp]) {
      maxIndexByGroup[sGrp] = sIdx;
    }

    scheduleSRows.push({
      number: sNum,
      train: String(row[col.TRAIN] || '').trim(),
      sStation: col.S_STATION !== undefined ? String(row[col.S_STATION] || '').trim() : '',
      aStation: col.A_STATION !== undefined ? String(row[col.A_STATION] || '').trim() : '',
      bTime: col.B_TIME !== undefined ? String(row[col.B_TIME] || '').trim() : '',
      sTime: String(row[col.S_TIME] || '').trim(),
      aTime: String(row[col.A_TIME] || '').trim(),
      group: sGrp,
      index: sIdx
    });
  }

  if (!scheduleSRows.length) {
    throw new Error('Schedule_S 中找不到任何 A / B / C 組資料。');
  }

  // 3. 讀取 Station
  var stationRows = [];
  if (stationSheet) {
    var rawSt = stationSheet.getDataRange().getDisplayValues();
    if (rawSt.length > 1) {
      var stHeader = rawSt[0].map(function (h) { return String(h || '').trim().toUpperCase(); });
      var cNo = stHeader.indexOf('NO') >= 0 ? stHeader.indexOf('NO') : 0;
      var cName = stHeader.indexOf('NAME') >= 0 ? stHeader.indexOf('NAME') : 1;
      var cKm = stHeader.indexOf('KM') >= 0 ? stHeader.indexOf('KM') : 2;

      for (var k = 1; k < rawSt.length; k++) {
        var st = rawSt[k];
        var name = String(st[cName] || '').trim();
        if (!name) continue;
        var rawKm = String(st[cKm] || '').trim();
        var km = rawKm !== '' ? Number(rawKm) : NaN;
        stationRows.push({
          no: String(st[cNo] || '').trim(),
          name: name,
          km: isFinite(km) ? km : null
        });
      }
    }
  }

  // 週期長度：以實際最大 Index 為準，若缺失則退回預設
  var groups = {};
  ALLOWED_GROUPS.forEach(function (g) {
    groups[g] = maxIndexByGroup[g] || DEFAULT_CYCLE_LENGTH[g];
  });

  return {
    schemaVersion: 1,
    effectiveDate: effectiveDate,
    generatedAt: new Date().toISOString(),
    groups: groups,
    schedule: scheduleRows,
    scheduleS: scheduleSRows,
    stations: stationRows
  };
}

function showDownloadModal_(data) {
  var jsonText = JSON.stringify(data, null, 2);
  var escaped = jsonText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  var html =
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<style>' +
    'body{font-family:-apple-system,BlinkMacSystemFont,"Noto Sans TC",sans-serif;margin:0;padding:16px;color:#1d2420;background:#f7f6f1;}' +
    '.meta{background:#fff;border:1px solid #e9e6dc;border-radius:12px;padding:12px 14px;font-size:13px;line-height:1.7;margin-bottom:12px;}' +
    '.badge{display:inline-block;background:#e6f3ec;color:#1e6b52;font-weight:700;padding:2px 8px;border-radius:999px;font-size:12px;margin-right:6px;}' +
    '.actions{display:flex;gap:8px;margin-bottom:12px;}' +
    'button{flex:1;padding:10px 14px;border:0;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;}' +
    '.primary{background:#1e6b52;color:#fff;}' +
    '.secondary{background:#ebe8df;color:#1d2420;}' +
    'textarea{width:100%;height:220px;box-sizing:border-box;font-family:Consolas,monospace;font-size:11px;border:1px solid #d7d3c8;border-radius:10px;padding:8px;background:#fff;}' +
    '.msg{font-size:12px;color:#1e6b52;min-height:18px;margin-top:6px;font-weight:700;}' +
    '</style></head><body>' +
    '<div class="meta">' +
    '<div><span class="badge">零個資驗證</span> 未讀取 Staff 工作表，僅含 A/B/C 公開班表</div>' +
    '<div>生效日：<strong>' + data.effectiveDate + '</strong>｜週期：A=' + data.groups.A + '、B=' + data.groups.B + '、C=' + data.groups.C + '</div>' +
    '<div>筆數：Schedule ' + data.schedule.length + ' 筆、Schedule_S ' + data.scheduleS.length + ' 筆、Station ' + data.stations.length + ' 筆</div>' +
    '</div>' +
    '<div class="actions">' +
    '<button class="primary" onclick="downloadJson()">⬇️ 下載 schedule.json</button>' +
    '<button class="secondary" onclick="copyJson()">📋 複製全部 JSON</button>' +
    '</div>' +
    '<textarea id="jsonBox" readonly>' + escaped + '</textarea>' +
    '<div class="msg" id="msg">下載後請覆蓋 GitHub（CHS）的 public/data/schedule.json 即可自動部署。</div>' +
    '<script>' +
    'function downloadJson(){' +
    '  var text=document.getElementById("jsonBox").value;' +
    '  var blob=new Blob([text],{type:"application/json;charset=utf-8"});' +
    '  var a=document.createElement("a");' +
    '  a.href=URL.createObjectURL(blob);' +
    '  a.download="schedule.json";' +
    '  document.body.appendChild(a);a.click();a.remove();' +
    '  document.getElementById("msg").textContent="✅ 已觸發下載 schedule.json！";' +
    '}' +
    'function copyJson(){' +
    '  var box=document.getElementById("jsonBox");box.select();document.execCommand("copy");' +
    '  document.getElementById("msg").textContent="✅ 已複製全部 JSON 到剪貼簿！";' +
    '}' +
    '</script></body></html>';

  var dialog = HtmlService.createHtmlOutput(html).setWidth(520).setHeight(430);
  SpreadsheetApp.getUi().showModalDialog(dialog, '嘉義車長公開班表 JSON 匯出');
}
