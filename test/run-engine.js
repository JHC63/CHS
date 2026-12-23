const fs = require('node:fs');
const path = require('node:path');
const E = require('../public/js/engine.js');

const dataPath = path.resolve(__dirname, '..', 'public', 'data', 'schedule.json');
const rawJson = fs.readFileSync(dataPath, 'utf8');
const scheduleData = JSON.parse(rawJson);
const ctx = E.createContext(scheduleData);

const checks = [];
function check(label, fn) {
  try {
    const detail = fn();
    checks.push({ ok: true, label, detail });
  } catch (err) {
    checks.push({ ok: false, label, detail: err.stack || err.message });
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

check('零個資結構與筆數驗證（僅 A/B/C，無 Staff）', () => {
  assert(!('staff' in scheduleData) && !('Staff' in scheduleData), '不應含 staff 欄位');
  assert(scheduleData.effectiveDate === '2026-07-01', 'effectiveDate 應為 2026-07-01');
  assert(scheduleData.schedule.length === 114, `schedule 應為 114，實際 ${scheduleData.schedule.length}`);
  assert(scheduleData.scheduleS.length === 219, `scheduleS 應為 219，實際 ${scheduleData.scheduleS.length}`);
  assert(scheduleData.stations.length === 126, `stations 應為 126，實際 ${scheduleData.stations.length}`);
  const badGroups = scheduleData.schedule.filter((r) => !['A', 'B', 'C'].includes(r.group));
  assert(badGroups.length === 0, '不應含非 A/B/C 群組');
  assert(ctx.shiftCatalog.length === 114, `shiftCatalog 應為 114，實際 ${ctx.shiftCatalog.length}`);
  return 'schedule=114, scheduleS=219, stations=126, groups=A/B/C only';
});

check('任意基準日輪值換算與原系統 100% 一致', () => {
  // 原系統 A組 baseIndex=1 在 2026-07-01 為 001-1 (idx 1)，在 2026-12-18 為 018-1 (idx 30)
  const p = { id: 'p1', name: '我', group: 'A', anchorDate: '2026-12-18', anchorIndex: 30, isSelf: true };
  const idx0701 = E.getPersonScheduleIndex(ctx, p, E.parseIsoDate('2026-07-01'));
  const idx1218 = E.getPersonScheduleIndex(ctx, p, E.parseIsoDate('2026-12-18'));
  const idx1219 = E.getPersonScheduleIndex(ctx, p, E.parseIsoDate('2026-12-19'));
  assert(idx0701 === 1, `2026-07-01 應為 1，實際 ${idx0701}`);
  assert(idx1218 === 30, `2026-12-18 應為 30，實際 ${idx1218}`);
  assert(idx1219 === 31, `2026-12-19 應為 31，實際 ${idx1219}`);

  const res = E.getPersonDays(ctx, p, '2026-12-18', 2);
  assert(res.days[0].label === '018-1' && res.days[0].summary === '12:03–09:33 (+1)',
    `12-18 應為 018-1 12:03–09:33 (+1)，實際 ${res.days[0].label} ${res.days[0].summary}`);
  assert(res.days[1].label === '018-2', `12-19 應為 018-2，實際 ${res.days[1].label}`);
  return '2026-07-01->001-1, 2026-12-18->018-1 (12:03–09:33 +1), 2026-12-19->018-2';
});

check('班表生效日（2026-07-01）保護與過期基準日偵測', () => {
  const p = { id: 'p1', name: '我', group: 'A', anchorDate: '2026-07-01', anchorIndex: 1 };
  let blocked = false;
  try {
    E.getPersonDays(ctx, p, '2026-06-30', 1);
  } catch (e) {
    blocked = /2026-07-01/.test(e.message);
  }
  assert(blocked, '2026-06-30 應被拒絕');

  const oldP = { id: 'p2', name: '舊基準', group: 'B', anchorDate: '2026-06-20', anchorIndex: 5 };
  assert(E.isPersonOutdated(ctx, oldP) === true, '舊基準日應標記 outdated');
  assert(E.isPersonOutdated(ctx, p) === false, '2026-07-01 不應標記 outdated');
  return 'before-effective blocked, outdated detection ok';
});

check('搜尋車次反查班號＋明後天預覽', () => {
  const hits = ctx.shiftCatalog.filter((sc) => sc.searchText.includes('3178'));
  assert(hits.some((h) => h.group === 'A' && h.number === '007-1'), '搜尋 3178 應命中 A 007-1');
  const pv = E.previewAnchorDays(ctx, 'A', '2026-12-23', 12);
  assert(pv.length === 3 && pv[0].number === '007-1' && pv[1].number === '007-2' && pv[2].number === '008',
    `三日預覽錯誤：${JSON.stringify(pv)}`);
  return `3178 -> A 007-1 -> ${pv.map((x) => x.number).join(' / ')}`;
});

check('多人多日對比矩陣與共同放假日（同休）偵測', () => {
  // 兩人在 2026-12-23 同時設定在例假 Index（A:7=004, C:7=061）
  const pA = { id: 'a', name: '我', group: 'A', anchorDate: '2026-12-23', anchorIndex: 7, isSelf: true };
  const pC = { id: 'c', name: '阿明', group: 'C', anchorDate: '2026-12-23', anchorIndex: 7 };
  const mat = E.compareMatrix(ctx, [pA, pC], '2026-12-23', 14);
  assert(mat.rows.length === 14, '應有 14 天');
  assert(mat.rows[0].allLeave === true, '12-23 兩人皆例假應標記 allLeave');
  assert(mat.commonLeaveCount >= 2, `14 天內應至少 2 天同休（第1天與第8天），實際 ${mat.commonLeaveCount}`);
  return `14 days, commonLeaveCount=${mat.commonLeaveCount}`;
});

check('多人單日時間軸＋同站重疊空檔（>= 15 分）偵測', () => {
  // A 002-1 (idx 3): 11:59 嘉義報到, 14:11-15:43 彰化中場, 17:19-19:38 嘉義中場
  // A 006-1 (idx 10): 13:11 嘉義報到, 15:20-16:14 彰化中場, 17:23-19:04 嘉義中場
  const p1 = { id: 'p1', name: '我', group: 'A', anchorDate: '2026-12-23', anchorIndex: 3 };
  const p2 = { id: 'p2', name: '王哥', group: 'A', anchorDate: '2026-12-23', anchorIndex: 10 };
  const dayCmp = E.compareDayTimeline(ctx, [p1, p2], '2026-12-23');
  const chgGap = dayCmp.sharedStationGaps.find((g) => g.station === '彰化' && g.durationMin === 23);
  const cyGap = dayCmp.sharedStationGaps.find((g) => g.station === '嘉義' && g.durationMin === 101);
  assert(!!chgGap, `應偵測到彰化 15:20–15:43 (23分) 空檔，實際 ${JSON.stringify(dayCmp.sharedStationGaps)}`);
  assert(!!cyGap, `應偵測到嘉義 17:23–19:04 (101分) 空檔，實際 ${JSON.stringify(dayCmp.sharedStationGaps)}`);
  return `彰化 ${chgGap.start}–${chgGap.end}(${chgGap.durationMin}m), 嘉義 ${cyGap.start}–${cyGap.end}(${cyGap.durationMin}m)`;
});

check('車次清單（只看名單 vs 全部 A/B/C）與順逆向里程判定', () => {
  const p1 = { id: 'p1', name: '我', group: 'A', anchorDate: '2026-12-23', anchorIndex: 12 }; // 007-1
  const rosterOnly = E.getTrainsForDate(ctx, [p1], '2026-12-23', 'roster');
  const allAbc = E.getTrainsForDate(ctx, [p1], '2026-12-23', 'all');
  assert(rosterOnly.count === 4, `A 007-1 應有 4 班車，實際 ${rosterOnly.count}`);
  assert(allAbc.count > 150, `全部 A/B/C 應 > 150 班，實際 ${allAbc.count}`);
  // 2274便 嘉義(291.8) -> 民雄(282.5) = 順向；270A 民雄 -> 嘉義 = 逆向
  const t2274 = rosterOnly.trains.find((t) => t.train === '2274便');
  assert(t2274 && t2274.direction === 'forward', '嘉義->民雄應為順向');
  return `roster=${rosterOnly.count}, all=${allAbc.count}, 2274便=${t2274.direction}`;
});

check('名單即時狀態快照（值乘中／非值乘／放假）', () => {
  const pWork = { id: 'p1', name: '我', group: 'A', anchorDate: '2026-12-23', anchorIndex: 12 }; // 3178 13:14-15:54
  const pLeave = { id: 'p2', name: '阿明', group: 'A', anchorDate: '2026-12-23', anchorIndex: 7 }; // 例假
  const st = E.getRosterStatus(ctx, [pWork, pLeave], '2026-12-23', '14:00');
  assert(st.working.length === 1 && st.working[0].title === '3178', '14:00 應值乘 3178');
  assert(st.leaving.length === 1 && st.leaving[0].category === '例假', '阿明應在放假清單');
  return `working=${st.working[0].person.name}:${st.working[0].title}, leaving=${st.leaving[0].person.name}:${st.leaving[0].category}`;
});

check('本機備份碼 UTF-8 編解碼與防呆（不經伺服器）', () => {
  const sample = [
    { id: '1', name: '我自己', group: 'A', anchorDate: '2026-12-23', anchorIndex: 12, isSelf: true },
    { id: '2', name: '搭檔阿強', group: 'C', anchorDate: '2026-07-01', anchorIndex: 5, isSelf: false },
  ];
  const code = E.encodeRosterBackup(sample);
  assert(code.startsWith('CS1:'), '應以 CS1: 開頭');
  const decoded = E.decodeRosterBackup(code, ctx);
  assert(decoded.length === 2 && decoded[0].name === '我自己' && decoded[1].name === '搭檔阿強', '中文還原失敗');
  assert(decoded[0].anchorIndex === 12 && decoded[1].group === 'C', '輪值資料還原錯誤');
  return `encodedLen=${code.length}, restored=${decoded.map((x) => x.name).join(',')}`;
});

check('UTC 凌晨 00:30 台北時區不變性驗證', () => {
  const ms = new Date('2026-12-23T00:30:00+08:00').getTime();
  assert(E.isoDate(E.getTaiwanToday(ms)) === '2026-12-23', '台北凌晨 00:30 應仍為 2026-12-23');
  return 'taipei 00:30 -> 2026-12-23';
});

const passed = checks.filter((c) => c.ok).length;
checks.forEach((c) => {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.label}`);
  console.log(`      ${c.detail}`);
});
console.log(`\n${passed}/${checks.length} passed (TZ=${process.env.TZ || 'local'})`);
if (passed !== checks.length) process.exit(1);
