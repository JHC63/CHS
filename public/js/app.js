/**
 * 嘉義車長班表（ABC組）純本機 PWA 互動邏輯
 *
 * 隱私原則：
 *   - 僅向伺服器載入公開班表 JSON（./data/schedule.json，無任何員工姓名）
 *   - 使用者自訂名單（名稱、組別、基準日、基準班號）100% 僅存於本機 localStorage
 */
(function () {
  'use strict';

  var E = window.ChiayiEngine;
  var STORAGE_ROSTER_KEY = 'chs:roster:v1';
  var STORAGE_PREFS_KEY = 'chs:prefs:v1';

  var state = {
    ctx: null,
    roster: [],
    activeTab: 'personal',
    // 個人頁狀態
    activePersonId: null,
    expandedWeekDates: {},
    calYear: null,
    calMonth: null,
    // 多人頁狀態（僅保留多日矩陣）
    compareSelectedIds: [],
    compareStartDate: '',
    compareDays: 14,
    compareCommonLeaveOnly: false,
    // 車次頁狀態（僅看我的名單）
    trainDate: '',
    trainQuery: '',
    trainOnlyUpcoming: false,
    trainFrom: '',
    trainTo: '',
    trainDir: 'all', // 'all' | 'forward' | 'reverse'
    // 名單狀態頁
    statusDate: '',
    statusTime: '', // '' = 現在
    // Modal 編輯狀態
    editor: null,
    toastTimer: null
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      el.classList.remove('show');
    }, 2400);
  }

  // ============================================================
  // 本機儲存（100% localStorage，零上傳）
  // ============================================================

  function loadLocalRoster() {
    try {
      var raw = localStorage.getItem(STORAGE_ROSTER_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      return [];
    }
  }

  function saveLocalRoster() {
    try {
      localStorage.setItem(STORAGE_ROSTER_KEY, JSON.stringify(state.roster));
    } catch (e) {
      showToast('本機儲存空間不足，請匯出備份碼保存');
    }
  }

  function loadPrefs() {
    try {
      var raw = localStorage.getItem(STORAGE_PREFS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify({
        activePersonId: state.activePersonId,
        compareSelectedIds: state.compareSelectedIds,
        compareDays: state.compareDays
      }));
    } catch (e) { /* ignore */ }
  }

  function getDefaultDateStr() {
    var today = E.getTaiwanToday();
    if (state.ctx && today.getTime() < state.ctx.effectiveDate.getTime()) {
      return state.ctx.effectiveDateStr;
    }
    return E.isoDate(today);
  }

  function getPersonById(id) {
    for (var i = 0; i < state.roster.length; i++) {
      if (state.roster[i].id === id) return state.roster[i];
    }
    return null;
  }

  function ensureValidSelections() {
    if (!state.roster.length) {
      state.activePersonId = null;
      state.compareSelectedIds = [];
      return;
    }
    if (!getPersonById(state.activePersonId)) {
      var self = state.roster.find(function (p) { return p.isSelf; });
      state.activePersonId = (self || state.roster[0]).id;
    }
    state.compareSelectedIds = state.compareSelectedIds.filter(function (id) {
      return !!getPersonById(id);
    });
    if (!state.compareSelectedIds.length) {
      state.compareSelectedIds = state.roster.slice(0, Math.min(4, state.roster.length)).map(function (p) {
        return p.id;
      });
    }
  }

  // ============================================================
  // 頂欄與導覽更新
  // ============================================================

  function renderTopBar() {
    var btn = document.getElementById('topPersonBtn');
    if (!btn) return;
    var active = getPersonById(state.activePersonId);
    if (!active) {
      btn.className = 'name-chip is-empty';
      btn.setAttribute('data-action', 'open-add-person');
      btn.innerHTML =
        '<span class="avatar"><svg class="icon icon-sm"><use href="#i-plus"></use></svg></span>' +
        '<span class="chip-text">新增名單</span>';
      return;
    }
    btn.className = 'name-chip';
    btn.setAttribute('data-action', 'goto-roster');
    var initial = active.name.slice(0, 1);
    btn.innerHTML =
      '<span class="avatar">' + esc(initial) + '</span>' +
      '<span class="chip-text">' + esc(active.name) + ' · ' + esc(active.group) + '</span>';
  }

  function updateTabBar() {
    var tabs = document.querySelectorAll('.tab[data-nav]');
    tabs.forEach(function (t) {
      var isAct = t.getAttribute('data-nav') === state.activeTab;
      t.classList.toggle('active', isAct);
      if (isAct) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });
  }

  function render() {
    ensureValidSelections();
    renderTopBar();
    updateTabBar();

    var main = document.getElementById('main');
    if (!main || !state.ctx) return;

    if (state.activeTab === 'personal') main.innerHTML = renderPersonalView();
    else if (state.activeTab === 'compare') main.innerHTML = renderCompareView();
    else if (state.activeTab === 'trains') main.innerHTML = renderTrainsView();
    else if (state.activeTab === 'roster') main.innerHTML = renderRosterView();
  }

  // ============================================================
  // 改點校準提醒橫幅
  // ============================================================

  function renderOutdatedBanner() {
    var outdated = state.roster.filter(function (p) { return E.isPersonOutdated(state.ctx, p); });
    if (!outdated.length) return '';
    return (
      '<div class="banner-warn">' +
        '<svg class="icon"><use href="#i-alert"></use></svg>' +
        '<div><strong>班表已更新（生效日 ' + esc(state.ctx.effectiveDateStr) + '）</strong><br>' +
        '名單中有 ' + outdated.length + ' 人的基準日早於生效日（' +
        esc(outdated.map(function (p) { return p.name; }).join('、')) +
        '），請到「名單」重新點選任一天班表校準。</div>' +
      '</div>'
    );
  }

  // ============================================================
  // 共用時間軸 HTML 產生器
  // ============================================================

  function renderSegmentsHtml(day, showLiveNow) {
    if (!day || !day.segments || !day.segments.length) {
      return '<div class="empty-state" style="padding:16px 8px">' + esc(day ? day.summary : '無班次明細') + '</div>';
    }
    var nowMs = Date.now();
    var nowPlaced = false;
    var html = '';

    day.segments.forEach(function (seg) {
      if (showLiveNow && !nowPlaced && seg.startMs > nowMs && nowMs >= day.firstStartMs) {
        html += '<div class="now-divider">現在 ' + esc(E.hhmm(new Date(nowMs))) + '</div>';
        nowPlaced = true;
      }
      var isPast = showLiveNow && seg.endMs <= nowMs;
      var isCurr = showLiveNow && nowMs >= seg.startMs && nowMs < seg.endMs;
      var cls = 'seg-item is-' + seg.kind + (isPast ? ' is-past' : '') + (isCurr ? ' is-current' : '');
      var dirTag = '';
      if (seg.kind === 'train' && seg.direction) {
        dirTag = '<span class="badge ' + (seg.direction === 'forward' ? 'badge-green' : 'badge-blue') + '">' +
          (seg.direction === 'forward' ? '順向' : '逆向') + '</span>';
      }
      var offsetTag = seg.endDayOffset > 0 ? ' (+' + seg.endDayOffset + ')' : '';

      html +=
        '<div class="' + cls + '">' +
          '<div class="seg-time">' + esc(seg.start) + '<span class="end-t">' + esc(seg.end + offsetTag) + '</span></div>' +
          '<div class="seg-dot-col"><span class="seg-dot"></span></div>' +
          '<div>' +
            '<div class="seg-title">' + esc(seg.title) + dirTag +
              (isCurr ? '<span class="badge badge-red">進行中</span>' : '') +
            '</div>' +
            (seg.subtitle ? '<div class="seg-sub">' + esc(seg.subtitle) + '</div>' : '') +
            (seg.note ? '<div class="seg-note">' + esc(seg.note) + '</div>' : '') +
          '</div>' +
        '</div>';
    });

    return html;
  }

  function getHeroStatus(day, nowMs) {
    if (day.kind === 'leave') {
      var inLv = day.firstStartMs !== null && day.lastEndMs !== null &&
        nowMs >= day.firstStartMs && nowMs < day.lastEndMs;
      return inLv ? '休假中' : (day.leaveCategory || '放假');
    }
    if (day.kind !== 'work' || !day.segments.length) return '無班表';
    for (var i = 0; i < day.segments.length; i++) {
      var s = day.segments[i];
      if (nowMs >= s.startMs && nowMs < s.endMs) {
        return s.kind === 'train' ? ('值乘 ' + s.title) : s.title;
      }
    }
    if (nowMs < day.firstStartMs) return '尚未報到';
    if (nowMs >= day.lastEndMs) return '已收班';
    return '執勤中';
  }

  // ============================================================
  // 分頁 1：個人（主頁 + 未來 7 天 + 月曆）
  // ============================================================

  function renderOnboardingCard() {
    return (
      '<div class="view">' +
        '<div class="ticket">' +
          '<div class="hero">' +
            '<div class="hero-top"><span class="hero-kicker">ZERO-PII · 嘉義 A/B/C 組</span><span class="hero-status">本機運算</span></div>' +
            '<div class="hero-shift">建立你的班表</div>' +
            '<p class="hero-hint">依個資保護原則，本系統不儲存任何員工名單。只要設定「自訂名稱＋任一天基準日＋當天班號」，即可立即推算全年班表、月曆與多人同休對比。</p>' +
          '</div>' +
          '<div style="padding:16px;display:flex;flex-direction:column;gap:10px">' +
            '<button class="btn btn-primary btn-block" type="button" data-action="open-add-person" data-self="1">' +
              '<svg class="icon icon-sm"><use href="#i-plus"></use></svg>新增我的班表' +
            '</button>' +
            '<button class="btn btn-soft btn-block" type="button" data-action="open-import">' +
              '<svg class="icon icon-sm"><use href="#i-download"></use></svg>從備份碼還原名單' +
            '</button>' +
            '<div class="privacy-bar">' +
              '<svg class="icon icon-sm"><use href="#i-shield"></use></svg>' +
              '<span>所有人員名稱與基準日 100% 僅存於這支手機，離線也可查詢（班表生效日 ' + esc(state.ctx.effectiveDateStr) + '）。</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderPersonalView() {
    if (!state.roster.length) return renderOnboardingCard();

    var person = getPersonById(state.activePersonId);
    var todayStr = getDefaultDateStr();
    var nowMs = Date.now();
    var weekData = E.getPersonDays(state.ctx, person, todayStr, 8);
    var today = weekData.days[0];
    var next7 = weekData.days.slice(1);

    // 頂部快速切換名單膠囊
    var pills = '<div class="pill-strip">';
    state.roster.forEach(function (p) {
      var act = p.id === person.id;
      pills +=
        '<button type="button" class="person-pill' + (act ? ' active' : '') + '" data-action="select-person" data-id="' + esc(p.id) + '">' +
          '<span>' + esc(p.name) + (p.isSelf ? '（我）' : '') + '</span>' +
          '<span class="grp-dot">' + esc(p.group) + '</span>' +
        '</button>';
    });
    pills +=
      '<button type="button" class="person-pill add-pill" data-action="open-add-person">' +
        '<svg class="icon icon-sm"><use href="#i-plus"></use></svg><span>新增</span>' +
      '</button></div>';

    // Hero 卡片
    var heroCls = 'hero' + (today.kind === 'leave' ? ' is-leave' : today.kind === 'empty' ? ' is-empty' : '');
    var statusText = getHeroStatus(today, nowMs);
    var progressHtml = '';
    if (today.kind === 'work' && today.firstStartMs && today.lastEndMs > today.firstStartMs) {
      var pct = Math.max(0, Math.min(100, ((nowMs - today.firstStartMs) / (today.lastEndMs - today.firstStartMs)) * 100));
      progressHtml =
        '<div class="hero-progress">' +
          '<div class="progress-track"><div class="progress-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' +
          '<div class="progress-labels"><span>' + esc(E.hhmm(new Date(today.firstStartMs))) + '</span>' +
          '<span>' + esc(E.hhmm(new Date(today.lastEndMs))) + '</span></div>' +
        '</div>';
    }

    var heroHtml =
      '<div class="ticket">' +
        '<div class="' + heroCls + '">' +
          '<div class="hero-top">' +
            '<span class="hero-kicker">' + esc(today.date) + '（' + esc(today.weekday) + '）· ' + esc(person.group) + '組</span>' +
            '<span class="hero-status">' + esc(statusText) + '</span>' +
          '</div>' +
          '<div class="hero-shift">' + esc(today.label || '無班表') + '</div>' +
          '<div class="hero-meta">' +
            '<span>' + esc(person.name) + '</span>' +
            (today.summary ? '<span>· ' + esc(today.summary) + '</span>' : '') +
          '</div>' +
          progressHtml +
        '</div>' +
        '<div class="timeline">' + renderSegmentsHtml(today, true) + '</div>' +
      '</div>';

    // 未來 7 天
    var weekHtml = '<div class="section-head"><h2 class="section-title">未來 7 天</h2><span class="section-sub">點選展開明細</span></div><div class="week-list">';
    next7.forEach(function (d) {
      var isExp = !!state.expandedWeekDates[d.date];
      var isWknd = d.weekday === '日' || d.weekday === '六';
      var shortDate = d.date.slice(5).replace('-', '/');
      var badge = d.kind === 'leave'
        ? '<span class="badge badge-purple">' + esc(d.leaveCategory || '放假') + '</span>'
        : d.kind === 'work'
          ? '<span class="badge badge-green">' + esc(d.reportTime ? d.reportTime + ' 報到' : '上班') + '</span>'
          : '<span class="badge badge-gray">無</span>';

      weekHtml +=
        '<div class="week-row">' +
          '<button type="button" class="week-row-btn" data-action="toggle-week-day" data-date="' + esc(d.date) + '">' +
            '<div class="week-date">' + esc(shortDate) + '<span class="week-wd' + (isWknd ? ' is-wknd' : '') + '">(' + esc(d.weekday) + ')</span></div>' +
            '<div class="week-info">' +
              '<div class="week-label">' + esc(d.label || '—') + '</div>' +
              '<div class="week-sub">' + esc(d.summary) + '</div>' +
            '</div>' +
            badge +
          '</button>' +
          (isExp ? '<div class="week-detail">' + renderSegmentsHtml(d, false) + '</div>' : '') +
        '</div>';
    });
    weekHtml += '</div>';

    // 月曆
    var calHtml = renderCalendarCard(person);

    return '<div class="view">' + renderOutdatedBanner() + pills + heroHtml + weekHtml + calHtml + '</div>';
  }

  function renderCalendarCard(person) {
    var effParts = E.taipeiParts(state.ctx.effectiveDate);
    var todayStr = E.isoDate(E.getTaiwanToday());
    var monthData = E.getPersonMonth(state.ctx, person, state.calYear, state.calMonth);
    var canPrev = state.calYear > effParts.year ||
      (state.calYear === effParts.year && state.calMonth > effParts.month);

    var cells = '';
    E.WEEKDAYS.forEach(function (wd) {
      cells += '<div class="cal-wd">' + wd + '</div>';
    });
    for (var b = 0; b < monthData.firstWeekday; b++) {
      cells += '<div class="cal-cell is-blank"></div>';
    }
    monthData.days.forEach(function (d) {
      var dayNum = Number(d.date.slice(8));
      var isToday = d.date === todayStr;
      var isPast = d.date < todayStr;
      var cls = 'cal-cell' +
        (d.kind === 'before-effective' ? ' is-disabled' : '') +
        (d.kind === 'leave' ? ' is-leave' : '') +
        (isToday ? ' is-today' : isPast ? ' is-past' : '');
      var tag = '';
      if (d.kind === 'work') tag = d.reportTime || d.label;
      else if (d.kind === 'leave') tag = d.leaveCategory || '休';

      cells +=
        '<button type="button" class="' + cls + '" data-action="open-day-sheet" data-person="' + esc(person.id) + '" data-date="' + esc(d.date) + '">' +
          '<span class="cal-day-num">' + dayNum + '</span>' +
          '<span class="cal-day-tag">' + esc(tag) + '</span>' +
        '</button>';
    });

    return (
      '<div class="section-head"><h2 class="section-title">當月班表</h2><span class="section-sub">點日期看明細</span></div>' +
      '<div class="card">' +
        '<div class="cal-head">' +
          '<div class="cal-month-title">' + state.calYear + ' 年 ' + state.calMonth + ' 月</div>' +
          '<div class="cal-nav">' +
            '<button type="button" class="icon-btn" data-action="cal-prev"' + (canPrev ? '' : ' disabled') + ' aria-label="上個月"><svg class="icon icon-sm"><use href="#i-chevron-left"></use></svg></button>' +
            '<button type="button" class="icon-btn" data-action="cal-today" aria-label="回到本月" style="width:auto;padding:0 10px;font-size:12px;font-weight:800">本月</button>' +
            '<button type="button" class="icon-btn" data-action="cal-next" aria-label="下個月"><svg class="icon icon-sm"><use href="#i-chevron"></use></svg></button>' +
          '</div>' +
        '</div>' +
        '<div class="cal-grid">' + cells + '</div>' +
      '</div>'
    );
  }

  // ============================================================
  // 分頁 2：多人（多日矩陣＋共同放假日篩選）
  // ============================================================

  function renderCompareView() {
    if (!state.roster.length) {
      return (
        '<div class="view"><div class="card"><div class="empty-state">' +
        '<strong>尚未建立名單</strong>請先新增自己與同事的班表，即可查看多人班表矩陣與共同放假日。' +
        '<div style="margin-top:14px"><button class="btn btn-primary" type="button" data-action="open-add-person">新增人員</button></div>' +
        '</div></div></div>'
      );
    }

    var selectedPeople = state.roster.filter(function (p) {
      return state.compareSelectedIds.indexOf(p.id) !== -1;
    });

    // 人員勾選卡
    var chips = '<div class="pill-strip" style="margin-bottom:0">';
    state.roster.forEach(function (p) {
      var sel = state.compareSelectedIds.indexOf(p.id) !== -1;
      chips +=
        '<button type="button" class="person-pill' + (sel ? ' active' : '') + '" data-action="toggle-compare-person" data-id="' + esc(p.id) + '">' +
          '<span>' + esc(p.name) + '</span><span class="grp-dot">' + esc(p.group) + '</span>' +
        '</button>';
    });
    chips += '</div>';

    var selectorCard =
      '<div class="card">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">' +
          '<span style="font-size:13px;font-weight:800;color:var(--ink-2)">選擇顯示人員（已選 ' + selectedPeople.length + ' / ' + state.roster.length + '）</span>' +
          '<div style="display:flex;gap:6px">' +
            '<button type="button" class="btn btn-soft btn-sm" data-action="compare-select-all">全選</button>' +
            '<button type="button" class="btn btn-soft btn-sm" data-action="open-add-person">＋新增</button>' +
          '</div>' +
        '</div>' +
        chips +
      '</div>';

    var bodyHtml = !selectedPeople.length
      ? '<div class="card"><div class="empty-state"><strong>請至少勾選 1 位人員</strong>點選上方人員膠囊即可查看班表矩陣。</div></div>'
      : renderCompareMatrixBody(selectedPeople);

    return '<div class="view">' + renderOutdatedBanner() + selectorCard + bodyHtml + '</div>';
  }

  function renderCompareMatrixBody(selectedPeople) {
    var res = E.compareMatrix(state.ctx, selectedPeople, state.compareStartDate, state.compareDays);
    var rows = state.compareCommonLeaveOnly
      ? res.rows.filter(function (r) { return r.allLeave; })
      : res.rows;

    var controls =
      '<div class="card">' +
        '<div class="field-row" style="margin-bottom:10px">' +
          '<input class="input" style="flex:1;min-width:140px" type="date" id="compareStartInput" value="' + esc(state.compareStartDate) + '" min="' + esc(state.ctx.effectiveDateStr) + '">' +
          '<div style="display:flex;gap:4px">' +
            [7, 14, 30].map(function (d) {
              return '<button type="button" class="chip-toggle' + (state.compareDays === d ? ' active' : '') + '" data-action="set-compare-days" data-days="' + d + '">' + d + '天</button>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
          '<button type="button" class="chip-toggle is-purple' + (state.compareCommonLeaveOnly ? ' active' : '') + '" data-action="toggle-common-leave">' +
            '<svg class="icon icon-sm"><use href="#i-check"></use></svg>' +
            '<span>只看共同放假日（同休 ' + res.commonLeaveCount + ' 天）</span>' +
          '</button>' +
          '<span style="font-size:11.5px;color:var(--muted)">點班格看當日明細</span>' +
        '</div>' +
      '</div>';

    if (!rows.length) {
      return controls +
        '<div class="card"><div class="empty-state"><strong>這 ' + state.compareDays + ' 天內沒有共同放假日</strong>可切換為 30 天、調整起始日期或減少勾選人數。</div></div>';
    }

    var thead = '<thead><tr><th class="col-date">日期</th>' +
      selectedPeople.map(function (p) {
        return '<th>' + esc(p.name) + '<div style="font-size:10px;color:var(--muted);font-weight:700">' + esc(p.group) + '組</div></th>';
      }).join('') +
      '</tr></thead>';

    var tbody = '<tbody>' + rows.map(function (r) {
      var shortDate = r.date.slice(5).replace('-', '/');
      var wdCls = r.isWeekend ? ' style="color:var(--red)"' : '';
      var cellsHtml = r.cells.map(function (c) {
        var dv = c.day;
        var cls = 'm-cell-btn ' + (dv.kind === 'leave' ? 'is-leave' : dv.kind === 'work' ? 'is-work' : '');
        var topTxt = dv.kind === 'leave' ? (dv.leaveCategory || '放假') : (dv.label || '—');
        var subTxt = dv.kind === 'work' ? (dv.reportTime || '') : (dv.kind === 'leave' && dv.leaveCategory === '跨夜' ? dv.summary.split('–')[0] : '');
        return (
          '<td><button type="button" class="' + cls + '" data-action="open-day-sheet" data-person="' + esc(c.person.id) + '" data-date="' + esc(r.date) + '">' +
            '<span class="m-shift">' + esc(topTxt) + '</span>' +
            (subTxt ? '<span class="m-time">' + esc(subTxt) + '</span>' : '') +
          '</button></td>'
        );
      }).join('');

      return (
        '<tr' + (r.allLeave ? ' class="is-common-leave"' : '') + '>' +
          '<td class="col-date"><strong>' + esc(shortDate) + '</strong> <span' + wdCls + '>(' + esc(r.weekday) + ')</span>' +
            (r.allLeave ? '<div><span class="badge badge-purple" style="margin-top:2px">同休</span></div>' : '') +
          '</td>' +
          cellsHtml +
        '</tr>'
      );
    }).join('') + '</tbody>';

    return controls + '<div class="matrix-wrap" style="margin-top:12px"><table class="matrix-table">' + thead + tbody + '</table></div>';
  }

  // ============================================================
  // 分頁 3：車次（僅顯示我名單裡的人值乘的車次）
  // ============================================================

  function renderTrainsView() {
    if (!state.roster.length) {
      return (
        '<div class="view"><div class="card"><div class="empty-state">' +
        '<strong>尚未建立名單</strong>請先新增自己與同事的班表，這裡會自動列出名單人員當日值乘的所有車次。' +
        '<div style="margin-top:14px"><button class="btn btn-primary" type="button" data-action="open-add-person">新增人員</button></div>' +
        '</div></div></div>'
      );
    }

    var res = E.getTrainsForDate(state.ctx, state.roster, state.trainDate, 'roster');
    var nowMs = Date.now();
    var isToday = state.trainDate === E.isoDate(E.getTaiwanToday(nowMs));
    var canPrev = E.parseIsoDate(state.trainDate).getTime() > state.ctx.effectiveDate.getTime();
    var qNorm = E.toHalfWidth(state.trainQuery).trim().toLowerCase();

    var filtered = res.trains.filter(function (tr) {
      if (state.trainOnlyUpcoming && isToday && tr.startMs < nowMs) return false;
      if (state.trainFrom && tr.from !== state.trainFrom) return false;
      if (state.trainTo && tr.to !== state.trainTo) return false;
      if (state.trainDir !== 'all' && tr.direction !== state.trainDir) return false;
      if (qNorm) {
        var namesText = tr.people.map(function (p) { return p.name; }).join(' ');
        var hay = E.toHalfWidth([tr.train, tr.from, tr.to, tr.shiftLabel, namesText].join(' ')).toLowerCase();
        if (hay.indexOf(qNorm) === -1) return false;
      }
      return true;
    });

    var filterCard =
      '<div class="card">' +
        '<div class="date-stepper" style="margin-bottom:8px">' +
          '<button type="button" class="icon-btn" data-action="train-day-step" data-delta="-1"' + (canPrev ? '' : ' disabled') + '><svg class="icon icon-sm"><use href="#i-chevron-left"></use></svg></button>' +
          '<input class="input" type="date" id="trainDateInput" value="' + esc(state.trainDate) + '" min="' + esc(state.ctx.effectiveDateStr) + '">' +
          '<button type="button" class="icon-btn" data-action="train-day-step" data-delta="1"><svg class="icon icon-sm"><use href="#i-chevron"></use></svg></button>' +
        '</div>' +
        '<div class="field-row" style="margin-bottom:8px">' +
          '<input class="input" style="flex:1" type="search" id="trainSearchInput" placeholder="搜尋車次、名單姓名或車站…" value="' + esc(state.trainQuery) + '">' +
          (isToday
            ? '<button type="button" class="chip-toggle' + (state.trainOnlyUpcoming ? ' active' : '') + '" data-action="toggle-upcoming">只看未開</button>'
            : '') +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">' +
          '<select class="select" id="trainFromSelect" aria-label="起站"><option value="">起站：全部</option>' +
            state.ctx.stations.map(function (s) {
              return '<option value="' + esc(s) + '"' + (state.trainFrom === s ? ' selected' : '') + '>' + esc(s) + '</option>';
            }).join('') +
          '</select>' +
          '<select class="select" id="trainToSelect" aria-label="迄站"><option value="">迄站：全部</option>' +
            state.ctx.stations.map(function (s) {
              return '<option value="' + esc(s) + '"' + (state.trainTo === s ? ' selected' : '') + '>' + esc(s) + '</option>';
            }).join('') +
          '</select>' +
          '<select class="select" id="trainDirSelect" aria-label="方向">' +
            '<option value="all"' + (state.trainDir === 'all' ? ' selected' : '') + '>方向：全部</option>' +
            '<option value="forward"' + (state.trainDir === 'forward' ? ' selected' : '') + '>順向（北上）</option>' +
            '<option value="reverse"' + (state.trainDir === 'reverse' ? ' selected' : '') + '>逆向（南下）</option>' +
          '</select>' +
        '</div>' +
      '</div>';

    var listHtml = '<div class="section-head"><h2 class="section-title">名單值乘車次</h2><span class="section-sub">' + filtered.length + ' 班</span></div>';

    if (!filtered.length) {
      listHtml += '<div class="card"><div class="empty-state"><strong>查無符合條件的車次</strong>名單人員這天可能都在放假，或篩選條件過嚴。</div></div>';
    } else {
      var nowPlaced = false;
      filtered.forEach(function (tr) {
        if (isToday && !state.trainOnlyUpcoming && !nowPlaced && tr.startMs > nowMs) {
          listHtml += '<div class="now-divider">現在 ' + esc(E.hhmm(new Date(nowMs))) + '</div>';
          nowPlaced = true;
        }
        var isPast = isToday && tr.endMs <= nowMs;
        var personBadges = tr.people.map(function (p) {
          return '<span class="badge badge-green">' + esc(p.name) + '</span>';
        }).join(' ');

        listHtml +=
          '<button type="button" class="train-row' + (isPast ? ' is-past' : '') + '" data-action="open-day-sheet" data-person="' + esc(tr.people[0].id) + '" data-date="' + esc(state.trainDate) + '">' +
            '<div class="train-tcol"><span class="t-start">' + esc(tr.start) + '</span>' +
              '<span class="t-end">' + esc(tr.end) + (tr.endDayOffset > 0 ? ' (+' + tr.endDayOffset + ')' : '') + '</span></div>' +
            '<div>' +
              '<div class="train-no">' + esc(tr.train) + ' <span class="badge ' + (tr.direction === 'forward' ? 'badge-green' : 'badge-blue') + '" style="font-weight:700">' + (tr.direction === 'forward' ? '順' : '逆') + '</span></div>' +
              '<div class="train-route">' + esc(tr.from) + ' → ' + esc(tr.to) + '</div>' +
            '</div>' +
            '<div class="train-right">' +
              personBadges +
              '<span style="font-size:11px;color:var(--muted)">' + esc(tr.group + '組 ' + tr.shiftLabel) + '</span>' +
            '</div>' +
          '</button>';
      });
    }

    return '<div class="view">' + renderOutdatedBanner() + filterCard + listHtml + '</div>';
  }

  // ============================================================
  // 分頁 4：名單（即時狀態快照 + 人員管理 + 本機備份碼）
  // ============================================================

  function renderRosterView() {
    var html = '<div class="view">' + renderOutdatedBanner();

    // 1. 名單即時狀態卡片
    if (state.roster.length) {
      var st = E.getRosterStatus(state.ctx, state.roster, state.statusDate, state.statusTime);
      html +=
        '<div class="card">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px">' +
            '<strong style="font-size:15px">名單即時狀態</strong>' +
            '<span class="badge badge-green">' + esc(st.date.slice(5)) + ' (' + esc(st.weekday) + ') ' + esc(st.timeLabel) + '</span>' +
          '</div>' +
          '<div class="field-row" style="margin-bottom:10px">' +
            '<input class="input" style="flex:1" type="date" id="statusDateInput" value="' + esc(state.statusDate) + '" min="' + esc(state.ctx.effectiveDateStr) + '">' +
            '<input class="input" style="width:120px" type="time" id="statusTimeInput" value="' + esc(state.statusTime || st.timeValue) + '">' +
            (state.statusTime ? '<button type="button" class="btn btn-soft btn-sm" data-action="reset-status-now">現在</button>' : '') +
          '</div>';

      if (st.working.length) {
        html += '<div class="status-group"><div class="status-group-head"><span class="badge badge-green">值乘中</span><span>' + st.working.length + ' 人</span></div>';
        st.working.forEach(function (w) {
          html +=
            '<button type="button" class="status-hit" data-action="open-day-sheet" data-person="' + esc(w.person.id) + '" data-date="' + esc(st.date) + '">' +
              '<div><strong>' + esc(w.person.name) + '</strong> <span class="badge badge-gray">' + esc(w.title) + '</span>' +
              '<div style="font-size:12px;color:var(--muted);margin-top:2px">' + esc(w.subtitle) + '</div></div>' +
              '<span style="font-family:var(--mono);font-size:12px;font-weight:700">' + esc(w.time) + '</span>' +
            '</button>';
        });
        html += '</div>';
      }

      if (st.resting.length) {
        html += '<div class="status-group"><div class="status-group-head"><span class="badge badge-amber">非值乘</span><span>' + st.resting.length + ' 人</span></div>';
        st.resting.forEach(function (r) {
          html +=
            '<button type="button" class="status-hit" data-action="open-day-sheet" data-person="' + esc(r.person.id) + '" data-date="' + esc(st.date) + '">' +
              '<div><strong>' + esc(r.person.name) + '</strong> <span class="badge badge-amber">' + esc(r.station) + ' · ' + esc(r.title) + '</span>' +
              (r.note ? '<div style="font-size:11.5px;color:var(--muted);margin-top:2px">' + esc(r.note) + '</div>' : '') +
              '</div>' +
              '<span style="font-family:var(--mono);font-size:12px;font-weight:700">' + esc(r.time) + '</span>' +
            '</button>';
        });
        html += '</div>';
      }

      if (st.leaving.length) {
        html += '<div class="status-group"><div class="status-group-head"><span class="badge badge-purple">放假</span><span>' + st.leaving.length + ' 人</span></div>';
        st.leaving.forEach(function (lv) {
          html +=
            '<button type="button" class="status-hit" data-action="open-day-sheet" data-person="' + esc(lv.person.id) + '" data-date="' + esc(st.date) + '">' +
              '<div><strong>' + esc(lv.person.name) + '</strong> <span class="badge badge-purple">' + esc(lv.category) + '</span></div>' +
              '<span style="font-size:12px;color:var(--muted);font-weight:700">' + esc(lv.time) + '</span>' +
            '</button>';
        });
        html += '</div>';
      }

      if (st.offDuty.length) {
        html += '<div class="status-group"><div class="status-group-head"><span class="badge badge-gray">未報到／已收班</span><span>' + st.offDuty.length + ' 人</span></div>';
        st.offDuty.forEach(function (o) {
          html +=
            '<button type="button" class="status-hit" data-action="open-day-sheet" data-person="' + esc(o.person.id) + '" data-date="' + esc(st.date) + '">' +
              '<div><strong>' + esc(o.person.name) + '</strong> <span class="badge badge-gray">' + esc(o.phase) + '</span></div>' +
              '<span style="font-size:12px;color:var(--muted)">' + esc(o.shiftLabel + ' ' + o.summary) + '</span>' +
            '</button>';
        });
        html += '</div>';
      }

      html += '</div>';
    }

    // 2. 我的名單管理卡
    html +=
      '<div class="section-head"><h2 class="section-title">我的自訂名單（僅存本機）</h2><span class="section-sub">' + state.roster.length + ' 人</span></div>' +
      '<div class="card">';

    if (!state.roster.length) {
      html += '<div class="empty-state" style="padding:18px 8px"><strong>名單目前是空的</strong>新增你自己和常合作的同事，即可使用個人班表與多人對比。</div>';
    } else {
      var todayStr = getDefaultDateStr();
      state.roster.forEach(function (p, idx) {
        var anchorRow = state.ctx.workScheduleMap[p.group + '_' + p.anchorIndex];
        var anchorNum = anchorRow ? anchorRow.number : ('#' + p.anchorIndex);
        var todayView = E.getPersonDays(state.ctx, p, todayStr, 1).days[0];
        var outdated = E.isPersonOutdated(state.ctx, p);

        html +=
          '<div class="roster-item">' +
            '<div class="roster-main">' +
              '<div class="roster-name">' +
                '<span>' + esc(p.name) + '</span>' +
                (p.isSelf ? '<span class="badge badge-green">我</span>' : '') +
                '<span class="badge badge-gray">' + esc(p.group) + '組</span>' +
                (outdated ? '<span class="badge badge-red">需重新校準</span>' : '') +
              '</div>' +
              '<div class="roster-meta">' +
                '基準：' + esc(p.anchorDate) + ' → ' + esc(anchorNum) +
                '<br>今日：' + esc(todayView.label || '—') + '（' + esc(todayView.summary) + '）' +
              '</div>' +
            '</div>' +
            '<div class="roster-actions">' +
              '<button type="button" class="icon-btn" data-action="move-person" data-id="' + esc(p.id) + '" data-dir="-1"' + (idx === 0 ? ' disabled' : '') + ' aria-label="上移"><svg class="icon icon-sm"><use href="#i-arrow-up"></use></svg></button>' +
              '<button type="button" class="icon-btn" data-action="open-edit-person" data-id="' + esc(p.id) + '" aria-label="編輯"><svg class="icon icon-sm"><use href="#i-edit"></use></svg></button>' +
              '<button type="button" class="icon-btn" data-action="delete-person" data-id="' + esc(p.id) + '" aria-label="刪除" style="color:var(--red)"><svg class="icon icon-sm"><use href="#i-trash"></use></svg></button>' +
            '</div>' +
          '</div>';
      });
    }

    html +=
      '<div style="margin-top:12px">' +
        '<button type="button" class="btn btn-primary btn-block" data-action="open-add-person">' +
          '<svg class="icon icon-sm"><use href="#i-plus"></use></svg>新增人員（設定基準日與班號）' +
        '</button>' +
      '</div></div>';

    // 3. 備份與還原＋系統資訊卡
    html +=
      '<div class="section-head"><h2 class="section-title">本機備份與隱私說明</h2></div>' +
      '<div class="card">' +
        '<div class="privacy-bar" style="margin-bottom:12px">' +
          '<svg class="icon icon-sm"><use href="#i-shield"></use></svg>' +
          '<span>所有名單資料僅儲存在此瀏覽器本機，不會上傳至任何伺服器。換手機或清理快取前，請複製備份碼保存。</span>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">' +
          '<button type="button" class="btn btn-green-soft" data-action="copy-backup"' + (state.roster.length ? '' : ' disabled') + '>' +
            '<svg class="icon icon-sm"><use href="#i-copy"></use></svg>複製備份碼' +
          '</button>' +
          '<button type="button" class="btn btn-soft" data-action="open-import">' +
            '<svg class="icon icon-sm"><use href="#i-download"></use></svg>匯入備份碼' +
          '</button>' +
        '</div>' +
        '<div style="font-size:12px;color:var(--muted);line-height:1.6">' +
          '公開班表生效日：<strong>' + esc(state.ctx.effectiveDateStr) + '</strong>（僅限嘉義 A/B/C 組）<br>' +
          '週期長度：A 組 ' + state.ctx.cycleLengthByGroup.A + ' 天、B 組 ' + state.ctx.cycleLengthByGroup.B + ' 天、C 組 ' + state.ctx.cycleLengthByGroup.C + ' 天' +
        '</div>' +
      '</div>';

    html += '</div>';
    return html;
  }

  // ============================================================
  // Bottom Sheet：新增／編輯人員（含車次反搜＋三日即時預覽）
  // ============================================================

  function openPersonEditor(personId, defaultIsSelf) {
    var existing = personId ? getPersonById(personId) : null;
    state.editor = {
      mode: 'person',
      id: existing ? existing.id : null,
      name: existing ? existing.name : (defaultIsSelf && !state.roster.length ? '我' : ''),
      isSelf: existing ? !!existing.isSelf : (!state.roster.length || !!defaultIsSelf),
      anchorDate: existing ? existing.anchorDate : getDefaultDateStr(),
      groupFilter: existing ? existing.group : 'ALL',
      search: '',
      selectedGroup: existing ? existing.group : 'A',
      selectedIndex: existing ? existing.anchorIndex : 1
    };
    renderSheet();
  }

  function renderPersonEditorSheet() {
    var ed = state.editor;
    var q = E.toHalfWidth(ed.search).trim().toLowerCase();
    var filtered = state.ctx.shiftCatalog.filter(function (sc) {
      if (ed.groupFilter !== 'ALL' && sc.group !== ed.groupFilter) return false;
      if (q && sc.searchText.indexOf(q) === -1) return false;
      return true;
    });

    var preview = E.previewAnchorDays(state.ctx, ed.selectedGroup, ed.anchorDate, ed.selectedIndex);

    return (
      '<div class="sheet-backdrop" data-action="close-sheet">' +
        '<div class="sheet" role="dialog" aria-modal="true">' +
          '<div class="sheet-head">' +
            '<h3 class="sheet-title">' + (ed.id ? '編輯人員班表' : '新增人員班表') + '</h3>' +
            '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="關閉"><svg class="icon icon-sm"><use href="#i-close"></use></svg></button>' +
          '</div>' +
          '<div class="sheet-body">' +
            '<div class="form-group">' +
              '<label class="form-label" for="edName">自訂名稱（僅存在你手機，可用暱稱）</label>' +
              '<input class="input" id="edName" type="text" maxlength="20" placeholder="例如：我、阿明、王哥" value="' + esc(ed.name) + '">' +
            '</div>' +
            '<div class="form-group" style="display:flex;align-items:center;justify-content:space-between;gap:10px">' +
              '<div style="flex:1">' +
                '<label class="form-label" for="edDate">基準日（需 ≥ ' + esc(state.ctx.effectiveDateStr) + '）</label>' +
                '<input class="input" id="edDate" type="date" value="' + esc(ed.anchorDate) + '" min="' + esc(state.ctx.effectiveDateStr) + '">' +
              '</div>' +
              '<div style="padding-top:20px">' +
                '<button type="button" class="chip-toggle' + (ed.isSelf ? ' active' : '') + '" data-action="ed-toggle-self">設為「我」</button>' +
              '</div>' +
            '</div>' +
            '<div class="form-group">' +
              '<label class="form-label" for="edSearch">選擇基準日當天的班表（可打班號或車次如 3178 反查）</label>' +
              '<div style="display:flex;gap:5px;margin-bottom:6px">' +
                ['ALL', 'A', 'B', 'C'].map(function (g) {
                  return '<button type="button" class="chip-toggle' + (ed.groupFilter === g ? ' active' : '') + '" data-action="ed-group-filter" data-group="' + g + '">' +
                    (g === 'ALL' ? '全部' : g + '組') + '</button>';
                }).join('') +
              '</div>' +
              '<input class="input" id="edSearch" type="search" placeholder="輸入班號（007-1）、車次（3178）或例假…" value="' + esc(ed.search) + '" style="margin-bottom:6px">' +
              '<div class="shift-picker-list">' +
                (filtered.length ? filtered.map(function (sc) {
                  var sel = sc.group === ed.selectedGroup && sc.index === ed.selectedIndex;
                  return (
                    '<button type="button" class="shift-opt' + (sel ? ' selected' : '') + '" data-action="ed-pick-shift" data-group="' + esc(sc.group) + '" data-index="' + sc.index + '">' +
                      '<div class="shift-opt-main">' +
                        '<div class="shift-opt-top"><span class="badge ' + (sc.isLeave ? 'badge-purple' : 'badge-green') + '">' + esc(sc.group) + '組</span><span>' + esc(sc.number) + '</span></div>' +
                        '<div class="shift-opt-sub">' + esc(sc.train || '—') + '</div>' +
                      '</div>' +
                      '<div class="shift-opt-time">' + esc(sc.on ? (sc.on + (sc.off ? '–' + sc.off : '')) : (sc.isLeave ? '放假' : '')) + '</div>' +
                    '</button>'
                  );
                }).join('') : '<div style="padding:14px;text-align:center;font-size:13px;color:var(--muted)">找不到相符的 A/B/C 班表</div>') +
              '</div>' +
            '</div>' +
            '<div class="preview-box">' +
              '<div class="preview-box-title">校準即時預覽（確認明後天是否符合）</div>' +
              preview.map(function (pv) {
                return (
                  '<div class="preview-row">' +
                    '<span><strong>' + esc(pv.tag) + '</strong> ' + esc(pv.date.slice(5)) + '(' + esc(pv.weekday) + ')</span>' +
                    '<span style="font-weight:800;color:' + (pv.isLeave ? 'var(--purple)' : 'var(--green-dark)') + '">' +
                      esc(ed.selectedGroup + ' ' + pv.number) + ' · ' + esc(pv.train.slice(0, 18)) +
                    '</span>' +
                  '</div>'
                );
              }).join('') +
            '</div>' +
            '<button type="button" class="btn btn-primary btn-block" data-action="ed-save">儲存到我的名單</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  // ============================================================
  // Bottom Sheet：單日明細 & 備份碼匯入
  // ============================================================

  function openDayDetailSheet(title, subtitle, dayView) {
    state.editor = {
      mode: 'dayDetail',
      title: title,
      subtitle: subtitle,
      day: dayView
    };
    renderSheet();
  }

  function openImportSheet() {
    state.editor = { mode: 'import', text: '' };
    renderSheet();
  }

  function renderSheet() {
    var root = document.getElementById('sheetRoot');
    if (!root) return;
    if (!state.editor) {
      root.innerHTML = '';
      return;
    }

    if (state.editor.mode === 'person') {
      root.innerHTML = renderPersonEditorSheet();
      return;
    }

    if (state.editor.mode === 'dayDetail') {
      var dv = state.editor.day;
      root.innerHTML =
        '<div class="sheet-backdrop" data-action="close-sheet">' +
          '<div class="sheet" role="dialog" aria-modal="true">' +
            '<div class="sheet-head">' +
              '<div><h3 class="sheet-title">' + esc(state.editor.title) + '</h3>' +
              '<div style="font-size:12px;color:var(--muted);margin-top:2px">' + esc(state.editor.subtitle) + '</div></div>' +
              '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="關閉"><svg class="icon icon-sm"><use href="#i-close"></use></svg></button>' +
            '</div>' +
            '<div class="sheet-body">' +
              '<div style="margin-bottom:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
                '<span class="badge ' + (dv.kind === 'leave' ? 'badge-purple' : 'badge-green') + '">' + esc(dv.label || '—') + '</span>' +
                '<span style="font-size:13px;font-weight:700;color:var(--ink-2)">' + esc(dv.summary) + '</span>' +
              '</div>' +
              renderSegmentsHtml(dv, dv.date === E.isoDate(E.getTaiwanToday())) +
            '</div>' +
          '</div>' +
        '</div>';
      return;
    }

    if (state.editor.mode === 'import') {
      root.innerHTML =
        '<div class="sheet-backdrop" data-action="close-sheet">' +
          '<div class="sheet" role="dialog" aria-modal="true">' +
            '<div class="sheet-head">' +
              '<h3 class="sheet-title">匯入備份碼還原名單</h3>' +
              '<button type="button" class="icon-btn" data-action="close-sheet" aria-label="關閉"><svg class="icon icon-sm"><use href="#i-close"></use></svg></button>' +
            '</div>' +
            '<div class="sheet-body">' +
              '<div class="form-group">' +
                '<label class="form-label" for="importBox">請貼上之前複製的備份碼（CS1:...）或 JSON</label>' +
                '<textarea class="textarea" id="importBox" rows="5" placeholder="貼上 CS1:... 備份碼"></textarea>' +
              '</div>' +
              '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' +
                '<button type="button" class="btn btn-soft" data-action="do-import" data-mode="merge">合併進現有名單</button>' +
                '<button type="button" class="btn btn-primary" data-action="do-import" data-mode="replace">覆蓋現有名單</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';
    }
  }

  // ============================================================
  // 事件綁定
  // ============================================================

  document.addEventListener('click', function (ev) {
    var navBtn = ev.target.closest('[data-nav]');
    if (navBtn) {
      state.activeTab = navBtn.getAttribute('data-nav');
      render();
      window.scrollTo({ top: 0, behavior: 'instant' });
      return;
    }

    var el = ev.target.closest('[data-action]');
    if (!el) return;
    var act = el.getAttribute('data-action');

    if (act === 'close-sheet') {
      if (el.classList.contains('sheet-backdrop') && ev.target !== el) return;
      state.editor = null;
      renderSheet();
      return;
    }

    if (act === 'goto-roster') {
      state.activeTab = 'roster';
      render();
      return;
    }

    if (act === 'open-add-person') {
      openPersonEditor(null, el.getAttribute('data-self') === '1');
      return;
    }

    if (act === 'open-edit-person') {
      openPersonEditor(el.getAttribute('data-id'), false);
      return;
    }

    if (act === 'select-person') {
      state.activePersonId = el.getAttribute('data-id');
      state.expandedWeekDates = {};
      savePrefs();
      render();
      return;
    }

    if (act === 'toggle-week-day') {
      var dt = el.getAttribute('data-date');
      state.expandedWeekDates[dt] = !state.expandedWeekDates[dt];
      render();
      return;
    }

    if (act === 'cal-prev') {
      state.calMonth -= 1;
      if (state.calMonth < 1) { state.calMonth = 12; state.calYear -= 1; }
      render();
      return;
    }
    if (act === 'cal-next') {
      state.calMonth += 1;
      if (state.calMonth > 12) { state.calMonth = 1; state.calYear += 1; }
      render();
      return;
    }
    if (act === 'cal-today') {
      var tp = E.taipeiParts(E.parseIsoDate(getDefaultDateStr()));
      state.calYear = tp.year;
      state.calMonth = tp.month;
      render();
      return;
    }

    if (act === 'open-day-sheet') {
      var p = getPersonById(el.getAttribute('data-person'));
      var dateStr = el.getAttribute('data-date');
      if (!p || !dateStr || E.isBeforeEffectiveDate(state.ctx, dateStr)) return;
      var dv = E.getPersonDays(state.ctx, p, dateStr, 1).days[0];
      openDayDetailSheet(p.name + '（' + p.group + '組）', dv.date + '（' + dv.weekday + '）', dv);
      return;
    }

    // 多人頁事件
    if (act === 'toggle-compare-person') {
      var cid = el.getAttribute('data-id');
      var pos = state.compareSelectedIds.indexOf(cid);
      if (pos >= 0) state.compareSelectedIds.splice(pos, 1);
      else state.compareSelectedIds.push(cid);
      savePrefs();
      render();
      return;
    }
    if (act === 'compare-select-all') {
      state.compareSelectedIds = state.roster.map(function (p) { return p.id; });
      savePrefs();
      render();
      return;
    }
    if (act === 'set-compare-days') {
      state.compareDays = Number(el.getAttribute('data-days')) || 14;
      savePrefs();
      render();
      return;
    }
    if (act === 'toggle-common-leave') {
      state.compareCommonLeaveOnly = !state.compareCommonLeaveOnly;
      render();
      return;
    }

    // 車次頁事件
    if (act === 'train-day-step') {
      var td = Number(el.getAttribute('data-delta')) || 0;
      var tNext = E.addDays(E.parseIsoDate(state.trainDate), td);
      if (tNext.getTime() >= state.ctx.effectiveDate.getTime()) {
        state.trainDate = E.isoDate(tNext);
        render();
      }
      return;
    }
    if (act === 'toggle-upcoming') {
      state.trainOnlyUpcoming = !state.trainOnlyUpcoming;
      render();
      return;
    }

    // 名單管理事件
    if (act === 'reset-status-now') {
      state.statusDate = getDefaultDateStr();
      state.statusTime = '';
      render();
      return;
    }
    if (act === 'move-person') {
      var mid = el.getAttribute('data-id');
      var mdir = Number(el.getAttribute('data-dir')) || 0;
      var mi = state.roster.findIndex(function (p) { return p.id === mid; });
      var target = mi + mdir;
      if (mi >= 0 && target >= 0 && target < state.roster.length) {
        var tmp = state.roster[mi];
        state.roster[mi] = state.roster[target];
        state.roster[target] = tmp;
        saveLocalRoster();
        render();
      }
      return;
    }
    if (act === 'delete-person') {
      var did = el.getAttribute('data-id');
      var dp = getPersonById(did);
      if (!dp) return;
      if (!confirm('確定要從本機名單移除「' + dp.name + '」嗎？')) return;
      state.roster = state.roster.filter(function (p) { return p.id !== did; });
      saveLocalRoster();
      render();
      showToast('已移除 ' + dp.name);
      return;
    }

    // 備份與匯入
    if (act === 'copy-backup') {
      if (!state.roster.length) return;
      var code = E.encodeRosterBackup(state.roster);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(function () {
          showToast('已複製備份碼（共 ' + state.roster.length + ' 人）');
        }).catch(function () {
          prompt('請手動全選複製以下備份碼：', code);
        });
      } else {
        prompt('請手動全選複製以下備份碼：', code);
      }
      return;
    }
    if (act === 'open-import') {
      openImportSheet();
      return;
    }
    if (act === 'do-import') {
      var box = document.getElementById('importBox');
      var mode = el.getAttribute('data-mode');
      try {
        var imported = E.decodeRosterBackup(box ? box.value : '', state.ctx);
        if (mode === 'replace') {
          state.roster = imported;
        } else {
          state.roster = state.roster.concat(imported);
        }
        saveLocalRoster();
        state.editor = null;
        renderSheet();
        render();
        showToast('已匯入 ' + imported.length + ' 筆名單');
      } catch (err) {
        showToast(err.message || '匯入失敗');
      }
      return;
    }

    // 人員編輯器事件
    if (state.editor && state.editor.mode === 'person') {
      if (act === 'ed-toggle-self') {
        state.editor.isSelf = !state.editor.isSelf;
        renderSheet();
        return;
      }
      if (act === 'ed-group-filter') {
        state.editor.groupFilter = el.getAttribute('data-group');
        renderSheet();
        return;
      }
      if (act === 'ed-pick-shift') {
        state.editor.selectedGroup = el.getAttribute('data-group');
        state.editor.selectedIndex = Number(el.getAttribute('data-index'));
        renderSheet();
        return;
      }
      if (act === 'ed-save') {
        var nameInput = document.getElementById('edName');
        var dateInput = document.getElementById('edDate');
        var nm = String(nameInput ? nameInput.value : state.editor.name).trim();
        var ad = String(dateInput ? dateInput.value : state.editor.anchorDate).trim();
        if (!nm) { showToast('請輸入自訂名稱'); return; }
        var parsedAd = E.parseIsoDate(ad);
        if (!parsedAd || parsedAd.getTime() < state.ctx.effectiveDate.getTime()) {
          showToast('基準日必須在 ' + state.ctx.effectiveDateStr + '（含）以後');
          return;
        }

        if (state.editor.isSelf) {
          state.roster.forEach(function (p) { p.isSelf = false; });
        }

        if (state.editor.id) {
          var targetP = getPersonById(state.editor.id);
          if (targetP) {
            targetP.name = nm;
            targetP.group = state.editor.selectedGroup;
            targetP.anchorDate = E.isoDate(parsedAd);
            targetP.anchorIndex = state.editor.selectedIndex;
            targetP.isSelf = state.editor.isSelf;
          }
        } else {
          var newItem = {
            id: 'p_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
            name: nm,
            group: state.editor.selectedGroup,
            anchorDate: E.isoDate(parsedAd),
            anchorIndex: state.editor.selectedIndex,
            isSelf: state.editor.isSelf
          };
          if (newItem.isSelf) state.roster.unshift(newItem);
          else state.roster.push(newItem);
          state.activePersonId = newItem.id;
          if (state.compareSelectedIds.indexOf(newItem.id) === -1) {
            state.compareSelectedIds.push(newItem.id);
          }
        }

        saveLocalRoster();
        savePrefs();
        state.editor = null;
        renderSheet();
        render();
        showToast('已儲存「' + nm + '」');
      }
    }
  });

  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;

    if (t.id === 'edName' && state.editor) {
      state.editor.name = t.value;
    } else if (t.id === 'edSearch' && state.editor) {
      state.editor.search = t.value;
      var caret = t.selectionStart;
      renderSheet();
      var nextInput = document.getElementById('edSearch');
      if (nextInput) {
        nextInput.focus();
        try { nextInput.setSelectionRange(caret, caret); } catch (e) { /* ignore */ }
      }
    } else if (t.id === 'trainSearchInput') {
      state.trainQuery = t.value;
      var tc = t.selectionStart;
      render();
      var nextTrain = document.getElementById('trainSearchInput');
      if (nextTrain) {
        nextTrain.focus();
        try { nextTrain.setSelectionRange(tc, tc); } catch (e) { /* ignore */ }
      }
    }
  });

  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;

    if (t.id === 'edDate' && state.editor) {
      if (t.value && !E.isBeforeEffectiveDate(state.ctx, t.value)) {
        state.editor.anchorDate = t.value;
        renderSheet();
      } else {
        showToast('基準日不可早於 ' + state.ctx.effectiveDateStr);
        t.value = state.editor.anchorDate;
      }
    } else if (t.id === 'compareStartInput') {
      if (t.value && !E.isBeforeEffectiveDate(state.ctx, t.value)) {
        state.compareStartDate = t.value;
        render();
      } else {
        showToast('不可早於生效日 ' + state.ctx.effectiveDateStr);
        t.value = state.compareStartDate;
      }
    } else if (t.id === 'trainDateInput') {
      if (t.value && !E.isBeforeEffectiveDate(state.ctx, t.value)) {
        state.trainDate = t.value;
        render();
      } else {
        showToast('不可早於生效日 ' + state.ctx.effectiveDateStr);
        t.value = state.trainDate;
      }
    } else if (t.id === 'trainFromSelect') {
      state.trainFrom = t.value;
      render();
    } else if (t.id === 'trainToSelect') {
      state.trainTo = t.value;
      render();
    } else if (t.id === 'trainDirSelect') {
      state.trainDir = t.value;
      render();
    } else if (t.id === 'statusDateInput') {
      if (t.value && !E.isBeforeEffectiveDate(state.ctx, t.value)) {
        state.statusDate = t.value;
        render();
      } else {
        showToast('不可早於生效日 ' + state.ctx.effectiveDateStr);
        t.value = state.statusDate;
      }
    } else if (t.id === 'statusTimeInput') {
      state.statusTime = t.value;
      render();
    }
  });

  // ============================================================
  // 初始化：載入公開班表 JSON ＋ 註冊離線 PWA Service Worker
  // ============================================================

  function init() {
    if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* ignore */ });
    }

    fetch('./data/schedule.json', { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        state.ctx = E.createContext(data);
        state.roster = loadLocalRoster();

        var prefs = loadPrefs();
        if (prefs.activePersonId) state.activePersonId = prefs.activePersonId;
        if (Array.isArray(prefs.compareSelectedIds)) state.compareSelectedIds = prefs.compareSelectedIds;
        if (prefs.compareDays) state.compareDays = prefs.compareDays;

        var defaultDate = getDefaultDateStr();
        var dp = E.taipeiParts(E.parseIsoDate(defaultDate));
        state.calYear = dp.year;
        state.calMonth = dp.month;
        state.compareStartDate = defaultDate;
        state.trainDate = defaultDate;
        state.statusDate = defaultDate;

        render();
      })
      .catch(function (err) {
        var main = document.getElementById('main');
        if (main) {
          main.innerHTML =
            '<div class="card"><div class="empty-state">' +
              '<strong>公開班表載入失敗</strong>' + esc(err && err.message ? err.message : String(err)) +
              '<div style="margin-top:12px"><button class="btn btn-primary" type="button" onclick="location.reload()">重新載入</button></div>' +
            '</div></div>';
        }
      });
  }

  init();
})();
