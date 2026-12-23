/**
 * 嘉義車長（A/B/C 組）純前端班表計算與多人對比核心引擎
 *
 * 特性：
 *   - 零伺服器相依、瀏覽器與 Node 共用（UMD 掛載 window.ChiayiEngine / module.exports）
 *   - 固定 Asia/Taipei (UTC+8) 牆上時間運算，跨裝置／跨時區零偏差
 *   - 支援每人自訂「名稱＋組別＋基準日（>= 生效日）＋基準日班表」
 *   - 完整保留兩天連續班、跨夜班、前整報到、後整、順逆向里程判斷
 *   - 進階功能：多日對比矩陣、共同放假日（同休）篩選、單日同站重疊空檔偵測、名單即時狀態
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ChiayiEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000;
  var DAY_MS = 24 * 60 * 60 * 1000;
  var WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
  var LEAVE_KEYWORDS = ['休息日', '例假', '跨夜'];
  var CROSS_NIGHT_KEYWORD = '跨夜';
  var ALLOWED_GROUPS = ['A', 'B', 'C'];

  // ============================================================
  // Asia/Taipei (UTC+8) 固定時區工具
  // ============================================================

  function taipeiDate(year, month, day, hour, minute) {
    return new Date(
      Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0, 0) - TAIPEI_OFFSET_MS
    );
  }

  function taipeiParts(date) {
    var s = new Date(date.getTime() + TAIPEI_OFFSET_MS);
    return {
      year: s.getUTCFullYear(),
      month: s.getUTCMonth() + 1,
      day: s.getUTCDate(),
      hour: s.getUTCHours(),
      minute: s.getUTCMinutes(),
      weekday: s.getUTCDay()
    };
  }

  function taipeiDateOnly(date) {
    var p = taipeiParts(date);
    return taipeiDate(p.year, p.month, p.day, 0, 0);
  }

  function getTaiwanNowParts(nowMs) {
    return taipeiParts(new Date(nowMs === undefined ? Date.now() : nowMs));
  }

  function getTaiwanToday(nowMs) {
    var p = getTaiwanNowParts(nowMs);
    return taipeiDate(p.year, p.month, p.day, 0, 0);
  }

  function getTaiwanNow(nowMs) {
    var p = getTaiwanNowParts(nowMs);
    return taipeiDate(p.year, p.month, p.day, p.hour, p.minute);
  }

  function addDays(date, days) {
    return new Date(taipeiDateOnly(date).getTime() + days * DAY_MS);
  }

  function makeDateAtMinutes(date, minutes) {
    return new Date(taipeiDateOnly(date).getTime() + minutes * 60000);
  }

  function parseIsoDate(str) {
    if (str instanceof Date && !isNaN(str.getTime())) return taipeiDateOnly(str);
    var m = String(str || '').trim().match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var dt = taipeiDate(y, mo, d, 0, 0);
    if (isNaN(dt.getTime())) return null;
    var chk = taipeiParts(dt);
    if (chk.year !== y || chk.month !== mo || chk.day !== d) return null;
    return dt;
  }

  function isoDate(date) {
    var p = taipeiParts(date);
    return p.year + '-' + String(p.month).padStart(2, '0') + '-' + String(p.day).padStart(2, '0');
  }

  function formatTime(minutes) {
    if (minutes === null || minutes === undefined || isNaN(minutes)) return '--:--';
    var m = ((Math.round(minutes) % 1440) + 1440) % 1440;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }

  function hhmm(date) {
    var p = taipeiParts(date);
    return formatTime(p.hour * 60 + p.minute);
  }

  function dayOffset(start, end) {
    return Math.round((taipeiDateOnly(end).getTime() - taipeiDateOnly(start).getTime()) / DAY_MS);
  }

  function dateKey(date) {
    var p = taipeiParts(date);
    return p.year + '-' + p.month + '-' + p.day;
  }

  function formatDateTimeShort(date) {
    var p = taipeiParts(date);
    return p.month + '/' + p.day + ' ' + formatTime(p.hour * 60 + p.minute);
  }

  function formatInterval(start, end) {
    if (!start || !end) return '';
    var ps = taipeiParts(start);
    var pe = taipeiParts(end);
    var same = ps.year === pe.year && ps.month === pe.month && ps.day === pe.day;
    var sText = formatTime(ps.hour * 60 + ps.minute);
    var eText = formatTime(pe.hour * 60 + pe.minute);
    if (same) return sText + '–' + eText;
    return ps.month + '/' + ps.day + ' ' + sText + '–' + pe.month + '/' + pe.day + ' ' + eText;
  }

  // ============================================================
  // 字串／時間／車次輔助
  // ============================================================

  function toHalfWidth(str) {
    return String(str == null ? '' : str)
      .replace(/[\uFF01-\uFF5E]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
      })
      .replace(/\u3000/g, ' ');
  }

  function normalizeStationName(name) {
    return String(name || '')
      .replace(/\s+/g, '')
      .replace(/臺/g, '台')
      .replace(/火車站$/, '')
      .replace(/車站$/, '')
      .replace(/站$/, '')
      .trim();
  }

  function parseTimeToMinutes(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') {
      var total = Math.round((value % 1) * 1440);
      return ((total % 1440) + 1440) % 1440;
    }
    var s = toHalfWidth(String(value)).trim();
    if (!s) return null;
    var isPM = /(下午|pm)/i.test(s);
    var isAM = /(上午|am)/i.test(s);
    s = s.replace(/(上午|下午|am|pm)/gi, '').trim();
    var m = s.match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    var h = parseInt(m[1], 10);
    var min = parseInt(m[2], 10);
    if (isPM && h < 12) h += 12;
    if (isAM && h === 12) h = 0;
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  function parseShiftNumber(number) {
    var parts = String(number || '').split('-').map(function (p) { return p.trim(); });
    var day = parts.length > 1 ? parseInt(parts[1], 10) : null;
    var seq = parts.length > 2 ? parseInt(parts[2], 10) : null;
    return {
      base: parts[0] || '',
      day: day !== null && isNaN(day) ? null : day,
      seq: seq !== null && isNaN(seq) ? null : seq
    };
  }

  function isRestSchedule(row) {
    if (!row || !row.train) return false;
    var s = String(row.train);
    return s.indexOf('休息日') !== -1 || s.indexOf('例假') !== -1;
  }

  function isLeaveScheduleName(name) {
    var s = String(name || '');
    return LEAVE_KEYWORDS.some(function (k) { return s.indexOf(k) !== -1; });
  }

  function isCrossNightScheduleName(name) {
    return String(name || '').indexOf(CROSS_NIGHT_KEYWORD) !== -1;
  }

  function isPreciseMatch(text, keyword) {
    if (!text) return false;
    var escaped = String(keyword).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var re = new RegExp('(^|[^0-9])' + escaped + '([^0-9]|$)', 'i');
    return re.test(String(text));
  }

  function trainDirection(trainNo, fromStation, toStation, stationKms) {
    var fk = stationKms[normalizeStationName(fromStation)];
    var tk = stationKms[normalizeStationName(toStation)];
    if (fk !== undefined && tk !== undefined && fk !== tk) {
      return fk > tk ? 'forward' : 'reverse';
    }
    var m = String(trainNo || '').match(/(\d+)/);
    if (m) {
      var num = parseInt(m[1], 10);
      return num % 2 === 0 ? 'forward' : 'reverse';
    }
    return 'forward';
  }

  // ============================================================
  // 公開班表 Context 建構
  // ============================================================

  function createContext(data) {
    if (!data || !Array.isArray(data.scheduleS)) {
      throw new Error('班表資料格式錯誤：缺少 scheduleS');
    }

    var effectiveDateStr = String(data.effectiveDate || '2026-07-01').trim();
    var effectiveDate = parseIsoDate(effectiveDateStr);
    if (!effectiveDate) throw new Error('班表生效日格式錯誤：' + effectiveDateStr);

    var scheduleSMap = {};
    data.scheduleS.forEach(function (row) {
      var group = String(row.group || '').trim().toUpperCase();
      var index = parseInt(row.index, 10);
      var number = String(row.number || '').trim();
      if (ALLOWED_GROUPS.indexOf(group) === -1 || isNaN(index) || !number) return;

      var parsed = parseShiftNumber(number);
      var item = {
        number: number,
        train: String(row.train || '').trim(),
        sStation: String(row.sStation || '').trim(),
        aStation: String(row.aStation || '').trim(),
        bTimeMin: parseTimeToMinutes(row.bTime),
        sTimeMin: parseTimeToMinutes(row.sTime),
        aTimeMin: parseTimeToMinutes(row.aTime),
        group: group,
        index: index,
        seq: parsed.seq,
        shiftBase: parsed.base,
        shiftDay: parsed.day
      };

      var key = group + '_' + index;
      if (!scheduleSMap[key]) {
        scheduleSMap[key] = {
          key: key,
          group: group,
          index: index,
          shiftBase: item.shiftBase,
          shiftDay: item.shiftDay,
          rows: []
        };
      }
      if (!scheduleSMap[key].shiftBase && item.shiftBase) {
        scheduleSMap[key].shiftBase = item.shiftBase;
        scheduleSMap[key].shiftDay = item.shiftDay;
      }
      scheduleSMap[key].rows.push(item);
    });

    Object.keys(scheduleSMap).forEach(function (key) {
      scheduleSMap[key].rows.sort(function (a, b) {
        var sa = a.seq === null ? 9999 : a.seq;
        var sb = b.seq === null ? 9999 : b.seq;
        return sa - sb;
      });
    });

    var workScheduleMap = {};
    var scheduleRows = [];
    (data.schedule || []).forEach(function (row) {
      var group = String(row.group || '').trim().toUpperCase();
      var index = parseInt(row.index, 10);
      if (ALLOWED_GROUPS.indexOf(group) === -1 || isNaN(index)) return;
      var entry = {
        group: group,
        index: index,
        number: String(row.number || '').trim(),
        train: String(row.train || '').trim(),
        on: String(row.on || '').trim(),
        off: String(row.off || '').trim(),
        onMin: parseTimeToMinutes(row.on),
        offMin: parseTimeToMinutes(row.off)
      };
      workScheduleMap[group + '_' + index] = entry;
      scheduleRows.push(entry);
    });

    var cycleLengthByGroup = {};
    ALLOWED_GROUPS.forEach(function (g) {
      var configured = data.groups && data.groups[g] ? Number(data.groups[g]) : 0;
      if (configured > 0) {
        cycleLengthByGroup[g] = configured;
      } else {
        var maxIdx = 0;
        Object.keys(scheduleSMap).forEach(function (k) {
          if (scheduleSMap[k].group === g && scheduleSMap[k].index > maxIdx) {
            maxIdx = scheduleSMap[k].index;
          }
        });
        cycleLengthByGroup[g] = maxIdx;
      }
    });

    // 車站排序與里程對照
    var usedStations = {};
    Object.keys(scheduleSMap).forEach(function (k) {
      scheduleSMap[k].rows.forEach(function (r) {
        if (r.sStation) usedStations[r.sStation] = true;
        if (r.aStation) usedStations[r.aStation] = true;
      });
    });

    var stationOrder = {};
    var stationKms = {};
    var stList = (data.stations || [])
      .filter(function (s) { return s && s.name; })
      .map(function (s, idx) {
        var no = s.no ? Number(s.no) : Infinity;
        return { name: String(s.name).trim(), no: isNaN(no) ? Infinity : no, km: s.km, idx: idx };
      })
      .sort(function (a, b) { return a.no - b.no || a.idx - b.idx; });

    stList.forEach(function (s, idx) {
      var key = normalizeStationName(s.name);
      if (stationOrder[key] === undefined) stationOrder[key] = idx;
      if (s.km !== null && s.km !== undefined && isFinite(Number(s.km))) {
        stationKms[key] = Number(s.km);
      }
    });

    var stations = Object.keys(usedStations).sort(function (a, b) {
      var ia = stationOrder[normalizeStationName(a)];
      var ib = stationOrder[normalizeStationName(b)];
      if (ia === undefined) ia = 999999;
      if (ib === undefined) ib = 999999;
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b, 'zh-Hant');
    });

    // 建置可供選擇器搜尋的 114 個班表目錄
    var shiftCatalog = [];
    ALLOWED_GROUPS.forEach(function (g) {
      var len = cycleLengthByGroup[g] || 0;
      for (var idx = 1; idx <= len; idx++) {
        var key = g + '_' + idx;
        var w = workScheduleMap[key] || null;
        var slot = scheduleSMap[key] || null;
        var number = (w && w.number) || (slot ? formatShiftLabel(slot) : String(idx));
        var train = (w && w.train) || '';
        if (!train && slot && slot.rows.length) {
          train = slot.rows.map(function (r) { return r.train; }).filter(Boolean).join(' ');
        }
        var slotTrains = slot
          ? slot.rows.map(function (r) { return r.train; }).filter(Boolean)
          : [];
        var slotStations = slot
          ? slot.rows.reduce(function (acc, r) {
              if (r.sStation) acc.push(r.sStation);
              if (r.aStation) acc.push(r.aStation);
              return acc;
            }, [])
          : [];
        var detailTitle = slot && slot.rows.length === 1 && isLeaveScheduleName(slot.rows[0].train)
          ? slot.rows[0].train
          : train;

        shiftCatalog.push({
          key: key,
          group: g,
          index: idx,
          number: number,
          train: detailTitle || train,
          on: w ? w.on : '',
          off: w ? w.off : '',
          isLeave: isLeaveScheduleName(train),
          isCrossNight: isCrossNightScheduleName(train),
          trainsList: slotTrains,
          searchText: toHalfWidth(
            [g, g + '組', number, detailTitle, train, slotTrains.join(' '), slotStations.join(' ')].join(' ')
          ).toLowerCase()
        });
      }
    });

    return {
      schemaVersion: data.schemaVersion || 1,
      effectiveDateStr: isoDate(effectiveDate),
      effectiveDate: effectiveDate,
      generatedAt: data.generatedAt || null,
      cycleLengthByGroup: cycleLengthByGroup,
      scheduleSMap: scheduleSMap,
      workScheduleMap: workScheduleMap,
      scheduleRows: scheduleRows,
      stations: stations,
      stationKms: stationKms,
      shiftCatalog: shiftCatalog
    };
  }

  // ============================================================
  // 個人輪值換算與班次時間軸（保留全部台鐵嘉義車長規則）
  // ============================================================

  function getShiftIndexForAnchor(cycleLength, anchorDate, anchorIndex, targetDate) {
    var diffDays = Math.round(
      (taipeiDateOnly(targetDate).getTime() - taipeiDateOnly(anchorDate).getTime()) / DAY_MS
    );
    var raw = (anchorIndex - 1 + diffDays) % cycleLength;
    return (((raw % cycleLength) + cycleLength) % cycleLength) + 1;
  }

  function getPersonScheduleIndex(ctx, person, date) {
    var L = ctx.cycleLengthByGroup[person.group];
    if (!L) return null;
    var anchor = parseIsoDate(person.anchorDate);
    if (!anchor) return null;
    return getShiftIndexForAnchor(L, anchor, Number(person.anchorIndex), date);
  }

  function isPersonOutdated(ctx, person) {
    var anchor = parseIsoDate(person.anchorDate);
    if (!anchor) return true;
    return anchor.getTime() < ctx.effectiveDate.getTime();
  }

  function isBeforeEffectiveDate(ctx, date) {
    var d = parseIsoDate(date);
    if (!d) return true;
    return d.getTime() < ctx.effectiveDate.getTime();
  }

  function formatShiftLabel(slot) {
    if (!slot) return '';
    var base = slot.shiftBase || '';
    if (slot.shiftDay === null || slot.shiftDay === undefined || isNaN(slot.shiftDay)) {
      return String(base);
    }
    return base + '-' + slot.shiftDay;
  }

  function getFirstTrainReportStart(firstTrain) {
    var name = String(firstTrain.row.train || '').trim();
    if (name === '7202' || name === '7801') {
      return new Date(firstTrain.start.getTime() - 60 * 60000);
    }
    if (name === '7802' || name === '7201') {
      var fixedMin = name === '7802' ? 14 * 60 + 59 : 15 * 60 + 57;
      var start = makeDateAtMinutes(firstTrain.start, fixedMin);
      if (start.getTime() >= firstTrain.start.getTime()) return new Date(firstTrain.start.getTime());
      return start;
    }
    if (name.indexOf('便') !== -1) {
      return new Date(firstTrain.start.getTime() - 30 * 60000);
    }
    return new Date(firstTrain.start.getTime() - 40 * 60000);
  }

  function getLastTrainPostEnd(lastTrain) {
    var name = String(lastTrain.row.train || '').trim();
    var buf = 30;
    if (name === '7202' || name === '7801' || name === '7802' || name === '7201') buf = 60;
    else if (name.indexOf('便') !== -1) buf = 20;
    return new Date(lastTrain.end.getTime() + buf * 60000);
  }

  function getSlotCrossNightTime(slot, date) {
    if (!slot || !Array.isArray(slot.rows)) return null;
    for (var i = 0; i < slot.rows.length; i++) {
      var row = slot.rows[i];
      if (String(row.train || '').indexOf(CROSS_NIGHT_KEYWORD) === -1) continue;
      var mins = null;
      if (row.aTimeMin !== null && row.aTimeMin !== undefined && !isNaN(row.aTimeMin)) mins = row.aTimeMin;
      else if (row.sTimeMin !== null && row.sTimeMin !== undefined && !isNaN(row.sTimeMin)) mins = row.sTimeMin;
      if (mins !== null) return makeDateAtMinutes(date, mins);
    }
    return null;
  }

  function isCrossNightDay(workRow, slot) {
    if (!workRow || !isCrossNightScheduleName(workRow.train)) return false;
    if (!slot || !Array.isArray(slot.rows)) return false;
    var hasCross = slot.rows.some(function (r) {
      return String(r.train || '').indexOf(CROSS_NIGHT_KEYWORD) !== -1;
    });
    if (!hasCross) return false;
    var hasNormal = slot.rows.some(function (r) {
      if (String(r.train || '').indexOf(CROSS_NIGHT_KEYWORD) !== -1) return false;
      return r.sTimeMin !== null && r.aTimeMin !== null;
    });
    return !hasNormal;
  }

  function isContinuousShiftSlot(prevSlot, nextSlot) {
    if (!prevSlot || !nextSlot) return false;
    if (!prevSlot.shiftBase || prevSlot.shiftBase !== nextSlot.shiftBase) return false;
    if (prevSlot.shiftDay === null || nextSlot.shiftDay === null) return false;
    return nextSlot.shiftDay === prevSlot.shiftDay + 1;
  }

  function buildSlotTimeline(slot, date) {
    var trains = [];
    var prevEnd = null;
    slot.rows.forEach(function (row) {
      if (String(row.train || '').indexOf(CROSS_NIGHT_KEYWORD) !== -1) return;
      if (row.sTimeMin === null || row.aTimeMin === null) return;

      var start = makeDateAtMinutes(date, row.sTimeMin);
      if (prevEnd && start.getTime() < prevEnd.getTime()) {
        while (start.getTime() < prevEnd.getTime()) {
          start = new Date(start.getTime() + DAY_MS);
        }
      }
      var dur = row.aTimeMin - row.sTimeMin;
      if (dur < 0) dur += 1440;
      var end = new Date(start.getTime() + dur * 60000);

      trains.push({ start: start, end: end, row: row });
      prevEnd = end;
    });
    if (!trains.length) return null;

    var rests = [];
    for (var i = 0; i < trains.length - 1; i++) {
      var a = trains[i], b = trains[i + 1];
      if (b.start.getTime() > a.end.getTime()) {
        rests.push({
          start: a.end,
          end: b.start,
          station: a.row.aStation,
          prevTrain: a.row,
          nextTrain: b.row
        });
      }
    }
    return {
      trains: trains,
      rests: rests,
      firstTrain: trains[0],
      lastTrain: trains[trains.length - 1]
    };
  }

  function getLeaveCategory(workRow) {
    var name = workRow ? String(workRow.train || '').trim() : '';
    if (name.indexOf(CROSS_NIGHT_KEYWORD) !== -1) return '跨夜';
    if (name.indexOf('休息日') !== -1) return '休息日';
    if (name.indexOf('例假') !== -1) return '例假';
    return name || '放假';
  }

  function formatLeaveRange(iv, date) {
    var dayStart = makeDateAtMinutes(date, 0);
    var dayEnd = makeDateAtMinutes(addDays(date, 1), 0);
    var sMs = iv.start.getTime(), eMs = iv.end.getTime();
    if (sMs <= dayStart.getTime() && eMs >= dayEnd.getTime()) return '全天';
    var sText = sMs < dayStart.getTime()
      ? formatDateTimeShort(iv.start)
      : formatTime(Math.round((sMs - dayStart.getTime()) / 60000));
    var eText;
    if (eMs > dayEnd.getTime()) {
      eText = formatDateTimeShort(iv.end);
    } else {
      var endMin = Math.round((eMs - dayStart.getTime()) / 60000);
      eText = endMin >= 1440 ? '24:00' : formatTime(endMin);
    }
    return sText + '–' + eText;
  }

  function getRestIntervalLabel(iv) {
    if (iv.restKind === 'report') return '報到';
    if (iv.restKind === 'post') return '後整';
    if (iv.restKind === 'overnight') return 'D1下班';
    return '中場';
  }

  function buildPersonStatusIntervals(ctx, person, rangeStart, rangeEnd) {
    var start = addDays(rangeStart, 0);
    var end = addDays(rangeEnd, 0);
    var days = [];

    for (var d = start; d.getTime() <= end.getTime(); d = addDays(d, 1)) {
      var date = taipeiDateOnly(d);
      var idx = getPersonScheduleIndex(ctx, person, date);
      var key = idx !== null ? person.group + '_' + idx : '';
      var workRow = key ? (ctx.workScheduleMap[key] || null) : null;
      var slot = key ? (ctx.scheduleSMap[key] || null) : null;
      var isRest = isRestSchedule(workRow);
      var crossNight = !isRest && isCrossNightDay(workRow, slot);
      var timeline = (!isRest && !crossNight && slot && slot.rows.length)
        ? buildSlotTimeline(slot, date)
        : null;

      days.push({
        date: date,
        work: !!timeline,
        slot: timeline ? slot : null,
        timeline: timeline,
        workRow: workRow,
        isCrossNight: crossNight,
        crossNightSlot: crossNight ? slot : null,
        crossNightTime: crossNight ? getSlotCrossNightTime(slot, date) : null,
        crossNightStart: null
      });
    }

    var dayByDate = {};
    days.forEach(function (day) { dayByDate[dateKey(day.date)] = day; });

    var blocks = [];
    var current = null;
    days.forEach(function (day) {
      if (!day.work) { current = null; return; }
      var prev = current ? current.days[current.days.length - 1] : null;
      var cont = !!prev &&
        Math.round((day.date.getTime() - prev.date.getTime()) / DAY_MS) === 1 &&
        isContinuousShiftSlot(prev.slot, day.slot);
      if (!current || !cont) {
        current = { days: [], trains: [] };
        blocks.push(current);
      }
      current.days.push(day);
      day.timeline.trains.forEach(function (t) {
        current.trains.push({
          start: t.start, end: t.end, row: t.row, slot: day.slot, serviceDate: day.date
        });
      });
    });

    var trains = [];
    var rests = [];
    var leaves = [];

    blocks.forEach(function (block) {
      block.trains.sort(function (a, b) { return a.start.getTime() - b.start.getTime(); });
      if (!block.trains.length) return;
      var dayInfos = block.days.map(function (day) {
        return {
          day: day,
          firstTrain: day.timeline.firstTrain,
          lastTrain: day.timeline.lastTrain,
          reportStart: getFirstTrainReportStart(day.timeline.firstTrain),
          postEnd: getLastTrainPostEnd(day.timeline.lastTrain)
        };
      });

      block.trains.forEach(function (t) {
        trains.push({
          type: '值乘', start: t.start, end: t.end, row: t.row, slot: t.slot, serviceDate: t.serviceDate
        });
      });

      dayInfos.forEach(function (info, i) {
        var day = info.day, firstTrain = info.firstTrain, lastTrain = info.lastTrain;
        var reportStart = info.reportStart, postEnd = info.postEnd;
        var nextDayInfo = i < dayInfos.length - 1 ? dayInfos[i + 1] : null;
        var nextCal = dayByDate[dateKey(addDays(day.date, 1))];
        var nextCross = !nextDayInfo && nextCal && nextCal.isCrossNight &&
          isContinuousShiftSlot(day.slot, nextCal.crossNightSlot) ? nextCal : null;

        if (i === 0 && reportStart.getTime() < firstTrain.start.getTime()) {
          rests.push({
            type: '中場', restKind: 'report', start: reportStart, end: firstTrain.start,
            station: firstTrain.row.sStation, prevTrain: null, nextTrain: firstTrain.row,
            slot: day.slot, nextSlot: day.slot, serviceDate: day.date
          });
        }

        for (var j = 0; j < day.timeline.trains.length - 1; j++) {
          var a = day.timeline.trains[j], b = day.timeline.trains[j + 1];
          if (b.start.getTime() > a.end.getTime()) {
            rests.push({
              type: '中場', restKind: 'mid', start: a.end, end: b.start,
              station: a.row.aStation, prevTrain: a.row, nextTrain: b.row,
              slot: day.slot, nextSlot: day.slot, serviceDate: day.date
            });
          }
        }

        if (!nextDayInfo && !nextCross && lastTrain.end.getTime() < postEnd.getTime()) {
          rests.push({
            type: '中場', restKind: 'post', start: lastTrain.end, end: postEnd,
            station: lastTrain.row.aStation, prevTrain: lastTrain.row, nextTrain: null,
            slot: day.slot, nextSlot: day.slot, serviceDate: day.date
          });
        }

        if (nextDayInfo) {
          var ovS = lastTrain.end, ovE = nextDayInfo.firstTrain.start;
          if (ovS.getTime() < ovE.getTime()) {
            rests.push({
              type: '中場', restKind: 'overnight', start: ovS, end: ovE,
              station: lastTrain.row.aStation, prevTrain: lastTrain.row,
              nextTrain: nextDayInfo.firstTrain.row, slot: day.slot,
              nextSlot: nextDayInfo.day.slot, serviceDate: day.date, isOvernight: true
            });
          }
        }

        if (nextCross) {
          var cnS = lastTrain.end;
          var cnE = nextCross.crossNightTime;
          if (!cnE || cnE.getTime() < cnS.getTime()) cnE = postEnd;
          if (cnE.getTime() > cnS.getTime()) {
            rests.push({
              type: '中場', restKind: 'overnight', start: cnS, end: cnE,
              station: lastTrain.row.aStation, prevTrain: lastTrain.row, nextTrain: null,
              slot: day.slot, nextSlot: nextCross.crossNightSlot || day.slot,
              serviceDate: day.date, isOvernight: true, isCrossNightLeave: true
            });
          }
          nextCross.crossNightStart = cnE;
        }
      });
    });

    days.forEach(function (day, dayIndex) {
      if (day.work) return;
      var name = day.workRow ? String(day.workRow.train || '').trim() : '';
      if (!isLeaveScheduleName(name)) return;

      var dayStart = makeDateAtMinutes(day.date, 0);
      var dayEnd = makeDateAtMinutes(addDays(day.date, 1), 0);
      var lvStart = dayStart;

      if (day.isCrossNight) {
        var prevDay = dayByDate[dateKey(addDays(day.date, -1))];
        var prevPost = prevDay && prevDay.work && prevDay.timeline &&
          isContinuousShiftSlot(prevDay.slot, day.crossNightSlot)
          ? getLastTrainPostEnd(prevDay.timeline.lastTrain)
          : null;
        lvStart = day.crossNightStart || day.crossNightTime || prevPost || dayStart;
        if (lvStart.getTime() < dayStart.getTime() || lvStart.getTime() >= dayEnd.getTime()) {
          lvStart = dayStart;
        }
      }

      var lvEnd = dayEnd;
      for (var i = dayIndex + 1; i < days.length; i++) {
        var nextDay = days[i];
        if (nextDay.work && nextDay.timeline) {
          var repStart = getFirstTrainReportStart(nextDay.timeline.firstTrain);
          if (repStart.getTime() > lvStart.getTime()) lvEnd = repStart;
          break;
        }
      }

      leaves.push({
        type: '放假', start: lvStart, end: lvEnd, isCrossNight: day.isCrossNight,
        workRow: day.workRow, serviceDate: day.date
      });
    });

    return {
      trains: trains.sort(function (a, b) { return a.start.getTime() - b.start.getTime(); }),
      rests: rests.sort(function (a, b) { return a.start.getTime() - b.start.getTime(); }),
      leaves: leaves.sort(function (a, b) { return a.start.getTime() - b.start.getTime(); })
    };
  }

  function buildDayView(ctx, person, date, status) {
    var target = taipeiDateOnly(date).getTime();
    var idx = getPersonScheduleIndex(ctx, person, date);
    var key = idx !== null ? person.group + '_' + idx : '';
    var workRow = key ? (ctx.workScheduleMap[key] || null) : null;
    var slot = key ? (ctx.scheduleSMap[key] || null) : null;
    var shiftLabel = slot
      ? formatShiftLabel(slot)
      : (workRow && workRow.number ? String(workRow.number).trim() : '');
    var workName = workRow ? String(workRow.train || '').trim() : '';
    var isRest = isRestSchedule(workRow);
    var crossNight = isCrossNightDay(workRow, slot);
    var isLeaveName = isLeaveScheduleName(workName);
    var timeline = (!isRest && !crossNight && slot && slot.rows.length)
      ? buildSlotTimeline(slot, date)
      : null;

    var pParts = taipeiParts(date);
    var day = {
      date: isoDate(date),
      weekday: WEEKDAYS[pParts.weekday],
      group: person.group,
      index: idx,
      label: shiftLabel || workName,
      workName: workName,
      kind: 'empty',
      summary: '查無班表',
      reportTime: '',
      leaveCategory: '',
      leaveRange: '',
      firstStartMs: null,
      lastEndMs: null,
      segments: []
    };

    function findLeave() {
      for (var i = 0; i < status.leaves.length; i++) {
        if (status.leaves[i].serviceDate.getTime() === target) return status.leaves[i];
      }
      return null;
    }

    if (crossNight) {
      day.kind = 'leave';
      day.leaveCategory = '跨夜';
      var lvC = findLeave();
      if (lvC) {
        day.leaveRange = formatLeaveRange(lvC, date);
        day.firstStartMs = lvC.start.getTime();
        day.lastEndMs = lvC.end.getTime();
      }
      day.label = shiftLabel || '跨夜';
      day.summary = day.leaveRange || '跨夜';
      return day;
    }

    if (timeline) {
      day.kind = 'work';
      var segments = [];

      status.trains.forEach(function (t) {
        if (t.serviceDate.getTime() !== target) return;
        segments.push({
          kind: 'train',
          title: String(t.row.train || ''),
          subtitle: (t.row.sStation || '') + ' → ' + (t.row.aStation || ''),
          station: t.row.sStation || '',
          toStation: t.row.aStation || '',
          startMs: t.start.getTime(),
          endMs: t.end.getTime(),
          start: hhmm(t.start),
          end: hhmm(t.end),
          endDayOffset: dayOffset(t.start, t.end),
          direction: trainDirection(t.row.train, t.row.sStation, t.row.aStation, ctx.stationKms)
        });
      });

      status.rests.forEach(function (r) {
        if (r.serviceDate.getTime() !== target) return;
        var kind = r.restKind === 'report' ? 'report' :
          r.restKind === 'post' ? 'post' :
          r.restKind === 'overnight' ? 'overnight' : 'rest';
        segments.push({
          kind: kind,
          title: getRestIntervalLabel(r),
          subtitle: r.station || '',
          station: r.station || '',
          startMs: r.start.getTime(),
          endMs: r.end.getTime(),
          start: hhmm(r.start),
          end: hhmm(r.end),
          endDayOffset: dayOffset(r.start, r.end),
          note: r.nextTrain
            ? '下一班 ' + r.nextTrain.train + ' ' + r.nextTrain.sStation + '→' +
              r.nextTrain.aStation + ' ' + formatTime(r.nextTrain.sTimeMin)
            : ''
        });
      });

      // 兩天班第二天補報到
      var prevDate = addDays(date, -1);
      var prevIdx = getPersonScheduleIndex(ctx, person, prevDate);
      var prevKey = prevIdx !== null ? person.group + '_' + prevIdx : '';
      var prevWork = prevKey ? (ctx.workScheduleMap[prevKey] || null) : null;
      var prevSlot = prevKey ? (ctx.scheduleSMap[prevKey] || null) : null;
      if (prevSlot && prevSlot.rows.length && !isRestSchedule(prevWork) &&
          !isCrossNightDay(prevWork, prevSlot) && isContinuousShiftSlot(prevSlot, slot)) {
        var firstTr = timeline.firstTrain;
        var repStart = getFirstTrainReportStart(firstTr);
        if (repStart.getTime() < firstTr.start.getTime() &&
            !segments.some(function (s) { return s.kind === 'report' && s.startMs === repStart.getTime(); })) {
          segments.push({
            kind: 'report', title: '報到', subtitle: firstTr.row.sStation || '',
            station: firstTr.row.sStation || '', startMs: repStart.getTime(),
            endMs: firstTr.start.getTime(), start: hhmm(repStart), end: hhmm(firstTr.start),
            endDayOffset: 0, note: ''
          });
        }
      }

      segments.sort(function (a, b) { return a.startMs - b.startMs || a.endMs - b.endMs; });
      day.segments = segments;

      if (segments.length) {
        day.firstStartMs = segments[0].startMs;
        day.lastEndMs = segments.reduce(function (mx, s) { return Math.max(mx, s.endMs); }, segments[0].endMs);
        day.reportTime = segments[0].start;
        var off = dayOffset(new Date(day.firstStartMs), new Date(day.lastEndMs));
        day.summary = hhmm(new Date(day.firstStartMs)) + '–' + hhmm(new Date(day.lastEndMs)) +
          (off > 0 ? ' (+' + off + ')' : '');
      }
      return day;
    }

    if (isLeaveName) {
      day.kind = 'leave';
      day.leaveCategory = getLeaveCategory(workRow);
      var lv = findLeave();
      if (lv) {
        day.leaveRange = formatLeaveRange(lv, date);
        day.firstStartMs = lv.start.getTime();
        day.lastEndMs = lv.end.getTime();
      }
      day.label = workName || shiftLabel;
      day.summary = day.leaveRange || '放假';
      return day;
    }

    return day;
  }

  // ============================================================
  // 公開查詢介面（個人、月曆、基準預覽、多人對比、車次、狀態）
  // ============================================================

  function getPersonDays(ctx, person, startDateStr, dayCount) {
    var start = parseIsoDate(startDateStr) || getTaiwanToday();
    if (start.getTime() < ctx.effectiveDate.getTime()) {
      throw new Error('無法查詢班表生效日（' + ctx.effectiveDateStr + '）以前的日期。');
    }
    var count = Math.max(1, Math.min(31, Number(dayCount) || 7));
    var status = buildPersonStatusIntervals(ctx, person, addDays(start, -1), addDays(start, count + 7));
    var days = [];
    for (var i = 0; i < count; i++) {
      days.push(buildDayView(ctx, person, addDays(start, i), status));
    }
    return {
      person: person,
      start: isoDate(start),
      days: days
    };
  }

  function getPersonMonth(ctx, person, year, month) {
    var first = taipeiDate(year, month, 1);
    var last = taipeiDate(year, month + 1, 0);
    var monthDays = taipeiParts(last).day;
    var status = buildPersonStatusIntervals(ctx, person, addDays(first, -1), addDays(last, 7));
    var days = [];
    for (var i = 0; i < monthDays; i++) {
      var d = addDays(first, i);
      if (d.getTime() < ctx.effectiveDate.getTime()) {
        var p = taipeiParts(d);
        days.push({
          date: isoDate(d),
          weekday: WEEKDAYS[p.weekday],
          kind: 'before-effective',
          label: '',
          summary: '',
          reportTime: '',
          leaveCategory: '',
          segments: []
        });
      } else {
        days.push(buildDayView(ctx, person, d, status));
      }
    }
    return {
      year: year,
      month: month,
      monthKey: year + '-' + String(month).padStart(2, '0'),
      firstWeekday: taipeiParts(first).weekday,
      monthDays: monthDays,
      days: days
    };
  }

  function getShiftDayView(ctx, group, index, dateStr) {
    var pseudoPerson = {
      id: '__shift_' + group + '_' + index,
      name: group + '組 ' + index,
      group: group,
      anchorDate: dateStr,
      anchorIndex: index
    };
    return getPersonDays(ctx, pseudoPerson, dateStr, 1).days[0];
  }

  function previewAnchorDays(ctx, group, anchorDateStr, anchorIndex) {
    var d0 = parseIsoDate(anchorDateStr);
    if (!d0) return [];
    var L = ctx.cycleLengthByGroup[group];
    if (!L) return [];
    var offsets = [
      { label: '當日', offset: 0 },
      { label: '明天', offset: 1 },
      { label: '後天', offset: 2 }
    ];
    return offsets.map(function (o) {
      var dt = addDays(d0, o.offset);
      var idx = getShiftIndexForAnchor(L, d0, Number(anchorIndex), dt);
      var w = ctx.workScheduleMap[group + '_' + idx] || null;
      var slot = ctx.scheduleSMap[group + '_' + idx] || null;
      var num = (w && w.number) || (slot ? formatShiftLabel(slot) : String(idx));
      var train = (w && w.train) || '';
      return {
        tag: o.label,
        date: isoDate(dt),
        weekday: WEEKDAYS[taipeiParts(dt).weekday],
        index: idx,
        number: num,
        train: train,
        on: w ? w.on : '',
        off: w ? w.off : '',
        isLeave: isLeaveScheduleName(train)
      };
    });
  }

  /**
   * 進階功能 1：多人多日對比矩陣（支援共同放假日篩選）
   */
  function compareMatrix(ctx, people, startDateStr, dayCount) {
    var start = parseIsoDate(startDateStr);
    if (!start || start.getTime() < ctx.effectiveDate.getTime()) {
      throw new Error('查詢日期不可早於班表生效日（' + ctx.effectiveDateStr + '）。');
    }
    var count = Math.max(1, Math.min(31, Number(dayCount) || 14));
    var perPersonDays = people.map(function (p) {
      return getPersonDays(ctx, p, isoDate(start), count).days;
    });

    var rows = [];
    var commonLeaveCount = 0;

    for (var i = 0; i < count; i++) {
      var dt = addDays(start, i);
      var parts = taipeiParts(dt);
      var cells = people.map(function (p, pi) {
        var dv = perPersonDays[pi][i];
        return {
          person: p,
          day: dv
        };
      });
      var leaveCount = cells.filter(function (c) { return c.day.kind === 'leave'; }).length;
      var workCount = cells.filter(function (c) { return c.day.kind === 'work'; }).length;
      var allLeave = people.length > 0 && leaveCount === people.length;
      if (allLeave) commonLeaveCount++;

      rows.push({
        date: isoDate(dt),
        weekday: WEEKDAYS[parts.weekday],
        isWeekend: parts.weekday === 0 || parts.weekday === 6,
        cells: cells,
        leaveCount: leaveCount,
        workCount: workCount,
        allLeave: allLeave
      });
    }

    return {
      start: isoDate(start),
      dayCount: count,
      people: people,
      rows: rows,
      commonLeaveCount: commonLeaveCount
    };
  }

  /**
   * 進階功能 2：多人單日時間軸對比 ＋ 自動偵測同站重疊非值乘空檔（>= 15 分）與同車次相遇
   */
  function compareDayTimeline(ctx, people, dateStr) {
    var date = parseIsoDate(dateStr);
    if (!date || date.getTime() < ctx.effectiveDate.getTime()) {
      throw new Error('查詢日期不可早於班表生效日（' + ctx.effectiveDateStr + '）。');
    }
    var dayStartMs = taipeiDateOnly(date).getTime();

    var entries = people.map(function (p) {
      var dv = getPersonDays(ctx, p, isoDate(date), 1).days[0];
      return { person: p, day: dv };
    });

    // 偵測同站重疊非值乘空檔（兩人以上在同一站同時處於 rest/report/post/overnight）
    var byStation = {};
    entries.forEach(function (entry) {
      entry.day.segments.forEach(function (seg) {
        if (seg.kind === 'train') return;
        if (!seg.station) return;
        var norm = normalizeStationName(seg.station);
        if (!norm) return;
        if (!byStation[norm]) byStation[norm] = { displayName: seg.station, items: [] };
        byStation[norm].items.push({
          person: entry.person,
          startMs: seg.startMs,
          endMs: seg.endMs,
          title: seg.title
        });
      });
    });

    var sharedStationGaps = [];
    Object.keys(byStation).forEach(function (norm) {
      var group = byStation[norm];
      var items = group.items;
      if (items.length < 2) return;

      // 掃描事件點，找出同時 >= 2 位不同人員在場的連續區間
      var points = [];
      items.forEach(function (it) {
        points.push(it.startMs, it.endMs);
      });
      points = points
        .filter(function (v, idx, arr) { return arr.indexOf(v) === idx; })
        .sort(function (a, b) { return a - b; });

      for (var i = 0; i < points.length - 1; i++) {
        var s = points[i], e = points[i + 1];
        var durMin = Math.round((e - s) / 60000);
        if (durMin < 15) continue;
        var present = [];
        var seenIds = {};
        items.forEach(function (it) {
          if (it.startMs <= s && it.endMs >= e && !seenIds[it.person.id]) {
            seenIds[it.person.id] = true;
            present.push(it.person);
          }
        });
        if (present.length >= 2) {
          var prev = sharedStationGaps[sharedStationGaps.length - 1];
          var samePeople = prev &&
            prev.station === group.displayName &&
            prev.endMs === s &&
            prev.people.length === present.length &&
            prev.people.every(function (pp, pi) { return pp.id === present[pi].id; });
          if (samePeople) {
            prev.endMs = e;
            prev.end = hhmm(new Date(e));
            prev.durationMin = Math.round((prev.endMs - prev.startMs) / 60000);
          } else {
            sharedStationGaps.push({
              station: group.displayName,
              startMs: s,
              endMs: e,
              start: hhmm(new Date(s)),
              end: hhmm(new Date(e)),
              durationMin: durMin,
              people: present
            });
          }
        }
      }
    });

    sharedStationGaps.sort(function (a, b) { return a.startMs - b.startMs || b.durationMin - a.durationMin; });

    // 偵測同車次相遇（去「便」字比對基數車次）
    var byTrain = {};
    entries.forEach(function (entry) {
      entry.day.segments.forEach(function (seg) {
        if (seg.kind !== 'train') return;
        var baseTrain = String(seg.title || '').replace(/便$/, '').replace(/\(.*?\)/g, '').trim();
        if (!baseTrain) return;
        if (!byTrain[baseTrain]) byTrain[baseTrain] = [];
        byTrain[baseTrain].push({
          person: entry.person,
          train: seg.title,
          subtitle: seg.subtitle,
          start: seg.start,
          end: seg.end,
          startMs: seg.startMs
        });
      });
    });

    var sharedTrains = [];
    Object.keys(byTrain).forEach(function (baseTrain) {
      var list = byTrain[baseTrain];
      var unique = {};
      list.forEach(function (x) { unique[x.person.id] = x; });
      var distinct = Object.keys(unique).map(function (k) { return unique[k]; });
      if (distinct.length >= 2) {
        distinct.sort(function (a, b) { return a.startMs - b.startMs; });
        sharedTrains.push({
          baseTrain: baseTrain,
          startMs: distinct[0].startMs,
          items: distinct
        });
      }
    });
    sharedTrains.sort(function (a, b) { return a.startMs - b.startMs; });

    return {
      date: isoDate(date),
      weekday: WEEKDAYS[taipeiParts(date).weekday],
      dayStartMs: dayStartMs,
      entries: entries,
      sharedStationGaps: sharedStationGaps,
      sharedTrains: sharedTrains
    };
  }

  /**
   * 車次清單：支援 scope='roster'（只看我名單裡的人）與 scope='all'（全部 A/B/C 班號）
   */
  function getTrainsForDate(ctx, people, dateStr, scope) {
    var date = parseIsoDate(dateStr);
    if (!date || date.getTime() < ctx.effectiveDate.getTime()) {
      throw new Error('查詢日期不可早於班表生效日（' + ctx.effectiveDateStr + '）。');
    }

    var trains = [];

    if (scope === 'all') {
      // 依每個班號列出全部車次，並把符合名單的人掛上標籤
      var peopleByShiftKey = {};
      people.forEach(function (p) {
        var idx = getPersonScheduleIndex(ctx, p, date);
        if (idx === null) return;
        var k = p.group + '_' + idx;
        if (!peopleByShiftKey[k]) peopleByShiftKey[k] = [];
        peopleByShiftKey[k].push(p);
      });

      ctx.shiftCatalog.forEach(function (sc) {
        var workRow = ctx.workScheduleMap[sc.key] || null;
        var slot = ctx.scheduleSMap[sc.key] || null;
        if (!slot || !slot.rows.length) return;
        if (isRestSchedule(workRow) || isCrossNightDay(workRow, slot)) return;
        var tl = buildSlotTimeline(slot, date);
        if (!tl) return;
        var matchedPeople = peopleByShiftKey[sc.key] || [];

        tl.trains.forEach(function (t) {
          trains.push({
            train: String(t.row.train || ''),
            from: t.row.sStation || '',
            to: t.row.aStation || '',
            start: hhmm(t.start),
            end: hhmm(t.end),
            endDayOffset: dayOffset(t.start, t.end),
            startMs: t.start.getTime(),
            endMs: t.end.getTime(),
            direction: trainDirection(t.row.train, t.row.sStation, t.row.aStation, ctx.stationKms),
            group: sc.group,
            index: sc.index,
            shiftLabel: formatShiftLabel(slot),
            people: matchedPeople
          });
        });
      });
    } else {
      // 只看我名單裡的人
      people.forEach(function (p) {
        var idx = getPersonScheduleIndex(ctx, p, date);
        if (idx === null) return;
        var key = p.group + '_' + idx;
        var workRow = ctx.workScheduleMap[key] || null;
        var slot = ctx.scheduleSMap[key] || null;
        if (!slot || !slot.rows.length) return;
        if (isRestSchedule(workRow) || isCrossNightDay(workRow, slot)) return;
        var tl = buildSlotTimeline(slot, date);
        if (!tl) return;

        tl.trains.forEach(function (t) {
          trains.push({
            train: String(t.row.train || ''),
            from: t.row.sStation || '',
            to: t.row.aStation || '',
            start: hhmm(t.start),
            end: hhmm(t.end),
            endDayOffset: dayOffset(t.start, t.end),
            startMs: t.start.getTime(),
            endMs: t.end.getTime(),
            direction: trainDirection(t.row.train, t.row.sStation, t.row.aStation, ctx.stationKms),
            group: p.group,
            index: idx,
            shiftLabel: formatShiftLabel(slot),
            people: [p]
          });
        });
      });
    }

    trains.sort(function (a, b) {
      return a.startMs - b.startMs ||
        a.from.localeCompare(b.from, 'zh-Hant') ||
        a.endMs - b.endMs ||
        a.train.localeCompare(b.train, 'zh-Hant');
    });

    return {
      date: isoDate(date),
      weekday: WEEKDAYS[taipeiParts(date).weekday],
      scope: scope,
      count: trains.length,
      trains: trains
    };
  }

  /**
   * 名單即時狀態快照（只看我名單裡的人在指定時間點在做什麼）
   */
  function getRosterStatus(ctx, people, dateStr, timeStr, nowMs) {
    var date = parseIsoDate(dateStr) || getTaiwanToday(nowMs);
    if (date.getTime() < ctx.effectiveDate.getTime()) {
      throw new Error('查詢日期不可早於班表生效日（' + ctx.effectiveDateStr + '）。');
    }

    var targetMin = parseTimeToMinutes(timeStr);
    var usingNow = targetMin === null;
    if (usingNow) {
      var np = getTaiwanNowParts(nowMs);
      targetMin = np.hour * 60 + np.minute;
    }

    var qStart = makeDateAtMinutes(date, targetMin);
    var qEnd = new Date(qStart.getTime() + 60000);

    var working = [];
    var resting = [];
    var leaving = [];
    var offDuty = [];

    people.forEach(function (p) {
      var status = buildPersonStatusIntervals(ctx, p, addDays(date, -2), addDays(date, 7));
      var dayView = buildDayView(ctx, p, date, status);

      // 1. 優先檢查值乘中
      var hitTrain = null;
      for (var i = 0; i < status.trains.length; i++) {
        var tr = status.trains[i];
        if (tr.start.getTime() < qEnd.getTime() && tr.end.getTime() > qStart.getTime()) {
          hitTrain = tr;
          break;
        }
      }
      if (hitTrain) {
        working.push({
          person: p,
          shiftLabel: formatShiftLabel(hitTrain.slot),
          title: hitTrain.row.train,
          subtitle: hitTrain.row.sStation + ' → ' + hitTrain.row.aStation,
          time: formatInterval(hitTrain.start, hitTrain.end),
          day: dayView
        });
        return;
      }

      // 2. 檢查非值乘（報到 / 中場 / 後整 / D1下班）
      var hitRest = null;
      for (var j = 0; j < status.rests.length; j++) {
        var r = status.rests[j];
        if (r.start.getTime() < qEnd.getTime() && r.end.getTime() > qStart.getTime()) {
          hitRest = r;
          break;
        }
      }
      if (hitRest) {
        resting.push({
          person: p,
          shiftLabel: formatShiftLabel(hitRest.slot),
          title: getRestIntervalLabel(hitRest),
          station: hitRest.station || '—',
          time: formatInterval(hitRest.start, hitRest.end),
          note: hitRest.nextTrain
            ? '下一班 ' + hitRest.nextTrain.train + ' ' + formatTime(hitRest.nextTrain.sTimeMin)
            : '',
          day: dayView
        });
        return;
      }

      // 3. 檢查放假
      var hitLeave = null;
      for (var k = 0; k < status.leaves.length; k++) {
        var lv = status.leaves[k];
        if (lv.start.getTime() < qEnd.getTime() && lv.end.getTime() > qStart.getTime()) {
          hitLeave = lv;
        }
      }
      if (hitLeave || dayView.kind === 'leave') {
        leaving.push({
          person: p,
          shiftLabel: dayView.label,
          category: hitLeave ? getLeaveCategory(hitLeave.workRow) : dayView.leaveCategory,
          time: hitLeave ? formatLeaveRange(hitLeave, date) : dayView.summary,
          day: dayView
        });
        return;
      }

      // 4. 上班日但該時間點尚未報到或已收班
      var phase = (dayView.firstStartMs && qStart.getTime() < dayView.firstStartMs)
        ? '尚未報到'
        : '已收班';
      offDuty.push({
        person: p,
        shiftLabel: dayView.label,
        phase: phase,
        summary: dayView.summary,
        day: dayView
      });
    });

    return {
      date: isoDate(date),
      weekday: WEEKDAYS[taipeiParts(date).weekday],
      timeLabel: (usingNow ? '現在 ' : '') + formatTime(targetMin),
      timeValue: formatTime(targetMin),
      working: working,
      resting: resting,
      leaving: leaving,
      offDuty: offDuty
    };
  }

  // ============================================================
  // 零雲端本機備份碼（支援 UTF-8 編解碼，iOS/Android 通用）
  // ============================================================

  function encodeRosterBackup(people) {
    var compact = {
      v: 1,
      p: (people || []).map(function (item) {
        return {
          n: String(item.name || '').trim(),
          g: item.group,
          d: item.anchorDate,
          i: Number(item.anchorIndex),
          s: item.isSelf ? 1 : 0
        };
      })
    };
    var json = JSON.stringify(compact);
    if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
      var bytes = new TextEncoder().encode(json);
      var bin = '';
      for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return 'CS1:' + btoa(bin);
    }
    return 'CS1:' + Buffer.from(json, 'utf8').toString('base64');
  }

  function decodeRosterBackup(rawInput, ctx) {
    var text = String(rawInput || '').trim();
    if (!text) throw new Error('請貼上備份碼或 JSON 內容。');

    var jsonText = text;
    if (text.indexOf('CS1:') === 0) {
      var b64 = text.slice(4).replace(/\s+/g, '');
      if (typeof TextDecoder !== 'undefined' && typeof atob === 'function') {
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        jsonText = new TextDecoder().decode(bytes);
      } else {
        jsonText = Buffer.from(b64, 'base64').toString('utf8');
      }
    }

    var parsed = JSON.parse(jsonText);
    var arr = Array.isArray(parsed) ? parsed : (parsed.p || parsed.people);
    if (!Array.isArray(arr) || !arr.length) {
      throw new Error('備份碼中找不到任何名單資料。');
    }

    var result = [];
    arr.forEach(function (item, idx) {
      var name = String(item.n !== undefined ? item.n : item.name || '').trim();
      var group = String(item.g !== undefined ? item.g : item.group || '').trim().toUpperCase();
      var anchorDate = String(item.d !== undefined ? item.d : item.anchorDate || '').trim();
      var anchorIndex = Number(item.i !== undefined ? item.i : item.anchorIndex);
      var isSelf = Boolean(item.s !== undefined ? item.s : item.isSelf);

      if (!name || ALLOWED_GROUPS.indexOf(group) === -1) return;
      var parsedDate = parseIsoDate(anchorDate);
      if (!parsedDate) return;
      if (ctx && parsedDate.getTime() < ctx.effectiveDate.getTime()) return;
      var maxLen = ctx ? (ctx.cycleLengthByGroup[group] || 99) : 99;
      if (!isFinite(anchorIndex) || anchorIndex < 1 || anchorIndex > maxLen) return;

      result.push({
        id: 'p_' + Date.now() + '_' + idx + '_' + Math.floor(Math.random() * 10000),
        name: name.slice(0, 20),
        group: group,
        anchorDate: isoDate(parsedDate),
        anchorIndex: anchorIndex,
        isSelf: isSelf
      });
    });

    if (!result.length) {
      throw new Error('備份碼格式無效，或所有人員基準日早於班表生效日。');
    }
    return result;
  }

  return {
    TAIPEI_OFFSET_MS: TAIPEI_OFFSET_MS,
    DAY_MS: DAY_MS,
    WEEKDAYS: WEEKDAYS,
    ALLOWED_GROUPS: ALLOWED_GROUPS,
    taipeiDate: taipeiDate,
    taipeiParts: taipeiParts,
    taipeiDateOnly: taipeiDateOnly,
    getTaiwanNowParts: getTaiwanNowParts,
    getTaiwanToday: getTaiwanToday,
    getTaiwanNow: getTaiwanNow,
    addDays: addDays,
    makeDateAtMinutes: makeDateAtMinutes,
    parseIsoDate: parseIsoDate,
    isoDate: isoDate,
    formatTime: formatTime,
    hhmm: hhmm,
    dayOffset: dayOffset,
    formatInterval: formatInterval,
    toHalfWidth: toHalfWidth,
    normalizeStationName: normalizeStationName,
    parseTimeToMinutes: parseTimeToMinutes,
    isPreciseMatch: isPreciseMatch,
    createContext: createContext,
    getShiftIndexForAnchor: getShiftIndexForAnchor,
    getPersonScheduleIndex: getPersonScheduleIndex,
    isPersonOutdated: isPersonOutdated,
    isBeforeEffectiveDate: isBeforeEffectiveDate,
    previewAnchorDays: previewAnchorDays,
    getPersonDays: getPersonDays,
    getPersonMonth: getPersonMonth,
    getShiftDayView: getShiftDayView,
    compareMatrix: compareMatrix,
    compareDayTimeline: compareDayTimeline,
    getTrainsForDate: getTrainsForDate,
    getRosterStatus: getRosterStatus,
    encodeRosterBackup: encodeRosterBackup,
    decodeRosterBackup: decodeRosterBackup
  };
});
