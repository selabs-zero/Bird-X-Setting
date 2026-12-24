/* Bird_X 설정 - UI controller (ES2017, no framework) - "현장 고대비" layout */
(function () {
  'use strict';
  var APP_VERSION = '0.2.1';
  var FOTA_WINDOW_S = 600;
  var STALE_MS = 5000;           /* status notifications come every second; older than this = stale */
  var P = window.BXP;

  function $(id) { return document.getElementById(id); }
  function qsa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function show(el, on) { el.hidden = !on; }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function two(n) { return ('0' + n).slice(-2); }
  function hms(t) { return two(t.getHours()) + ':' + two(t.getMinutes()) + ':' + two(t.getSeconds()); }
  function ico(id) { return '<svg class="ico" aria-hidden="true"><use href="#' + id + '"/></svg>'; }
  function statusHtml(s) { return '<span class="status st-' + s.cls + '">' + ico(s.ico) + '<span>' + esc(s.text) + '</span></span>'; }

  var ST = {     /* status class -> icon */
    ok: 'i-ok', warn: 'i-warn', danger: 'i-danger', off: 'i-off', info: 'i-info',
  };
  function S(cls, text) { return { cls: cls, ico: ST[cls], text: text }; }

  /* ---------------------------------------------------------------- log / toast */
  var logLines = [];
  function log(msg) {
    logLines.push(hms(new Date()) + '  ' + msg);
    if (logLines.length > 200) logLines.shift();
    $('log').textContent = logLines.join('\n');
  }
  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    show(el, true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { show(el, false); }, 2800);
  }
  function setMsg(id, text, cls) {
    var el = $(id);
    var icon = { ok: 'i-ok', err: 'i-danger', info: 'i-info' }[cls];
    el.innerHTML = text ? (icon ? ico(icon) : '') + '<span>' + esc(text) + '</span>' : '';
    el.className = 'msg' + (cls ? ' ' + cls : '');
  }

  /* ---------------------------------------------------------------- browser support */
  function browserProblem() {
    var ua = navigator.userAgent || '';
    var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    if (window.BirdxBle.supported()) return null;
    if (ios) {
      return '아이폰·아이패드의 기본 브라우저(Safari, Chrome)는 블루투스 연결을 지원하지 않습니다. ' +
        'App Store에서 <b>Bluefy</b> 앱을 설치한 뒤, Bluefy에서 이 주소를 열어 주세요.';
    }
    if (/SamsungBrowser/.test(ua)) {
      return '삼성 인터넷에서는 블루투스 연결이 동작하지 않을 수 있습니다. <b>Chrome</b> 앱에서 이 주소를 열어 주세요.';
    }
    if (!window.isSecureContext) return '보안 주소(https)로 열어야 블루투스를 사용할 수 있습니다.';
    return '이 브라우저는 블루투스 연결을 지원하지 않습니다. 안드로이드는 <b>Chrome</b>, 아이폰은 <b>Bluefy</b>를 사용하세요.';
  }

  /* ---------------------------------------------------------------- state */
  var ble = new window.BirdxBle(log);
  var conn = 'none';        /* none | connecting | online | offline | error */
  var connErr = '';
  var devInfo = null;
  var lastStatus = null;
  var lastRx = null;        /* Date of the last status notification */
  var devVals = null;       /* values read from the device {id: v} */
  var edit = {};            /* edited values {id: v} */
  var setState = 'idle';    /* idle | loading | error | ready */
  var setErr = '';
  var fwBeforeUpdate = null;
  var userDisconnect = false;
  var busy = false;
  var problem = null;
  var view = 'dashboard';

  function lagging() { return conn === 'online' && lastRx && (Date.now() - lastRx.getTime() > STALE_MS); }
  function stale() { return conn !== 'online' || lagging(); }
  function rxText() {
    if (!lastRx) return '';
    if (conn === 'online') return lagging() ? '수신 지연 · 마지막 수신 ' + hms(lastRx) : '';
    return '연결 끊김 · 마지막 수신 ' + hms(lastRx);
  }

  /* ---------------------------------------------------------------- status mapping */
  function devState(st) {
    if (conn !== 'online') return S('off', '오프라인');
    if (!st) return S('off', '상태 수신 대기');
    if (st.sys_mode === 4) return S('danger', '고장 (자동 재시작 예정)');
    if (st.sys_mode === 2 || (st.flags & 0x04)) return S('warn', '배터리 부족 (저전압 보호)');
    if (st.sys_mode === 3) return S('warn', '펌웨어 업데이트 중');
    if (st.sys_mode === 0) return S('off', '부팅 중');
    if (st.ctrl_state === 0) return S('warn', '정지');
    return S('ok', P.CTRL_STATE[st.ctrl_state] || ('상태 ' + st.ctrl_state));
  }
  function sysState(st) {
    var t = P.SYS_MODE[st.sys_mode] || String(st.sys_mode);
    return S({ 0: 'off', 1: 'ok', 2: 'warn', 3: 'warn', 4: 'danger' }[st.sys_mode] || 'off', t);
  }
  function batText(st) { return (st.bat_mv / 1000).toFixed(2) + ' V'; }
  function remainText(st) { return st.remain_s ? P.fmtDuration(st.remain_s) : '-'; }

  /* ---------------------------------------------------------------- alarms (derived from status, this session only) */
  var alarms = [];          /* {id, sev, text, time, acked} newest first */
  var activeConds = {};
  var alarmSeq = 0;
  var SEV_TEXT = { danger: '위험', warn: '경고', off: '오프라인' };
  var CONDS = [
    { key: 'fault', sev: 'danger', text: '장치 고장 - 잠시 후 자동으로 다시 시작합니다', test: function (s) { return s.sys_mode === 4; } },
    { key: 'lowbat', sev: 'warn', text: '배터리 부족 - 저전압 보호로 동작을 멈췄습니다', test: function (s) { return s.sys_mode === 2 || !!(s.flags & 0x04); } },
    { key: 'dfp', sev: 'warn', text: '소리 모듈이 응답하지 않습니다', test: function (s) { return !(s.flags & 0x01); } },
    { key: 'sd', sev: 'warn', text: 'SD카드(소리 파일)가 없습니다', test: function (s) { return (s.flags & 0x01) && !(s.flags & 0x02); } },
  ];
  function raise(sev, text) {
    alarms.unshift({ id: ++alarmSeq, sev: sev, text: text, time: new Date(), acked: false });
    if (alarms.length > 100) alarms.pop();
    log('알람(' + SEV_TEXT[sev] + '): ' + text);
  }
  function checkAlarms(st) {
    if (st.sys_mode === 0) return;               /* booting: modules not ready yet */
    CONDS.forEach(function (c) {
      var on = !!c.test(st);
      if (on && !activeConds[c.key]) raise(c.sev, c.text);
      activeConds[c.key] = on;
    });
  }
  function ack(id) {
    alarms.forEach(function (a) { if (id === 'all' || a.id === id) a.acked = true; });
    renderAlarms();
  }
  function alarmItem(a) {
    return '<li class="alarm st-' + a.sev + (a.acked ? ' acked' : '') + '">' + ico(ST[a.sev]) +
      '<span class="a-sev">' + SEV_TEXT[a.sev] + (a.acked ? ' · 확인됨' : '') +
      '<span class="a-time num">' + hms(a.time) + '</span></span>' +
      '<span class="a-text">' + esc(a.text) + '</span>' +
      (a.acked ? '' : '<button class="btn small" type="button" data-ack="' + a.id + '">확인</button>') + '</li>';
  }
  function renderAlarms() {
    var open = alarms.filter(function (a) { return !a.acked; });
    $('alarm-recent').innerHTML = open.slice(0, 3).map(alarmItem).join('');
    show($('alarm-recent-empty'), open.length === 0);
    $('alarm-all').innerHTML = alarms.map(alarmItem).join('');
    show($('alarm-all-empty'), alarms.length === 0);
    $('btn-ack-all').disabled = open.length === 0;
    $('top-alarm-n').textContent = String(open.length);
    $('top-alarm').classList.toggle('has', open.length > 0);
    $('top-alarm').setAttribute('aria-label', '미확인 알람 ' + open.length + '건');
  }
  document.addEventListener('click', function (ev) {
    var b = ev.target.closest ? ev.target.closest('[data-ack]') : null;
    if (b) ack(Number(b.getAttribute('data-ack')));
  });
  $('btn-ack-all').addEventListener('click', function () { ack('all'); });

  /* ---------------------------------------------------------------- views */
  function setView(v) {
    view = v;
    qsa('.view').forEach(function (el) { show(el, el.id === 'view-' + v); });
    var menuKey = v === 'detail' ? 'dashboard' : v;
    qsa('.menu-item').forEach(function (m) {
      var on = m.getAttribute('data-view') === menuKey;
      m.classList.toggle('active', on);
      m.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) m.setAttribute('aria-current', 'page'); else m.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    render();
  }
  qsa('.menu-item').forEach(function (m) {
    m.addEventListener('click', function () { setView(m.getAttribute('data-view')); });
  });
  qsa('.go-dash').forEach(function (b) { b.addEventListener('click', function () { setView('dashboard'); }); });
  $('dev-open').addEventListener('click', function () { setView('detail'); });
  $('btn-back').addEventListener('click', function () { setView('dashboard'); });
  $('btn-alarm-all').addEventListener('click', function () { setView('log'); });
  $('top-alarm').addEventListener('click', function () { setView('log'); });

  /* ---------------------------------------------------------------- render */
  function renderTop() {
    var c = { none: S('off', '미연결'), connecting: S('info', '연결 중'), online: S('ok', '연결됨'),
      offline: S('off', '끊김'), error: S('danger', '연결 실패') }[conn];
    if (lagging()) c = S('warn', '수신 지연');
    $('top-conn').className = 'chip st-' + c.cls;
    $('top-conn-text').textContent = c.text;
  }

  function renderDash() {
    var hasDev = !!(devInfo || lastStatus);
    show($('dev-empty'), conn === 'none');
    show($('dev-loading'), conn === 'connecting');
    show($('dev-error'), conn === 'error');
    $('dev-error-msg').textContent = connErr;
    var showDev = (conn === 'online' || conn === 'offline' || conn === 'error') && hasDev;
    show($('dev-open'), showDev);

    if (showDev) {
      var st = lastStatus;
      var s = devState(st);
      $('dev-name').textContent = (devInfo && devInfo.name) || 'BirdX';
      $('dev-state').className = 'status st-' + s.cls;
      $('dev-state-ico').setAttribute('href', '#' + s.ico);
      $('dev-state-text').textContent = s.text;
      $('dev-remain').textContent = st ? remainText(st) : '-';
      $('dev-bat').textContent = st ? batText(st) : '-';
      $('dev-fw').textContent = devInfo ? devInfo.fw : '-';
      $('dev-open').classList.toggle('stale', stale());
      var rx = rxText();
      $('dev-rx').textContent = rx;
      show($('dev-rx'), !!rx);
    }

    var on = conn === 'online';
    var known = !!ble.device;
    show($('btn-connect'), !on);
    $('btn-connect').textContent = known ? '다른 장치' : '장치 연결';
    $('btn-connect').className = known ? 'btn' : 'btn primary';
    show($('btn-reconnect'), !on && known);
    $('btn-reconnect').className = known ? 'btn primary' : 'btn';
    show($('btn-disconnect'), on);
    $('btn-connect').disabled = busy || !!problem;
    $('btn-reconnect').disabled = busy || !!problem;
  }

  function cell(id, html) { $(id).innerHTML = html; }
  function renderDetail() {
    var st = lastStatus;
    $('det-table').classList.toggle('stale', stale());
    var rx = rxText();
    $('det-rx').textContent = rx;
    show($('det-rx'), !!rx);
    $('det-name').textContent = (devInfo && devInfo.name) || '-';
    $('det-ver').textContent = devInfo ? devInfo.fw + ' / ' + devInfo.hw : '-';
    if (!st) {
      ['det-mode', 'det-ctrl', 'det-remain', 'det-bat', 'det-vol', 'det-pir', 'det-dfp', 'det-sd', 'det-fota', 'det-chip']
        .forEach(function (id) { $(id).textContent = '-'; });
      return;
    }
    cell('det-mode', statusHtml(sysState(st)));
    cell('det-ctrl', statusHtml(st.ctrl_state === 0 ? S('warn', '정지') : S('ok', P.CTRL_STATE[st.ctrl_state] || String(st.ctrl_state))));
    $('det-remain').textContent = remainText(st);
    cell('det-bat', st.flags & 0x04 ? statusHtml(S('warn', batText(st) + ' (저전압 보호 중)')) : esc(batText(st)));
    $('det-vol').textContent = (st.vol_applied === 0xff ? '-' : st.vol_applied + ' / 30') + (st.vol_src ? ' (앱)' : ' (노브)');
    var pir = st.pir_bits;
    cell('det-pir', statusHtml((pir & 0x30) ? S('ok', '최근 감지됨') : ((pir & 0x03) ? S('ok', '감지 중') : S('info', '감지 없음'))));
    cell('det-dfp', statusHtml(st.flags & 0x01 ? S('ok', '정상') : S('danger', '응답 없음')));
    cell('det-sd', statusHtml(st.flags & 0x02 ? S('ok', '정상') : S('warn', '없음')));
    cell('det-fota', statusHtml(st.fota_state ? S('warn', (P.FOTA_STATE[st.fota_state] || st.fota_state) + ' (' + P.fmtDuration(st.fota_remain_s) + ')')
      : S('off', P.FOTA_STATE[0])));
    $('det-chip').textContent = st.chip_c + ' °C';
  }

  function renderSettingsView() {
    var on = conn === 'online';
    var haveVals = !!devVals;
    show($('set-empty'), !on && !haveVals && conn !== 'connecting');
    show($('set-loading'), conn === 'connecting' || (on && setState === 'loading'));
    show($('set-error'), on && setState === 'error');
    $('set-error-msg').textContent = setErr;
    var showForm = haveVals && !(on && setState === 'loading');
    show($('set-form'), showForm);
    var offlineForm = showForm && !on;
    $('set-form').classList.toggle('stale-form', offlineForm);
    var rx = offlineForm ? '연결이 끊겨 마지막으로 읽은 값입니다. 바꾸려면 다시 연결하세요.' : '';
    $('set-rx').textContent = rx;
    show($('set-rx'), !!rx);
    if (showForm) renderSettings(!on);
  }

  function renderUpdateView() {
    var on = conn === 'online';
    show($('up-empty'), !on);
    show($('up-body'), on);
    if (on && lastStatus) renderFota(lastStatus);
    if (!on) { show($('up-active'), false); show($('up-idle'), true); }
  }

  function render() {
    renderTop();
    renderDash();
    renderDetail();
    renderSettingsView();
    renderUpdateView();
    renderAlarms();
  }

  /* ---------------------------------------------------------------- connection */
  function pinHint() { show($('pin-modal'), true); }
  $('btn-pin-ok').addEventListener('click', function () { show($('pin-modal'), false); });

  function doConnect(choose) {
    if (busy) return;
    busy = true;
    var prev = conn;
    conn = 'connecting';
    userDisconnect = false;
    render();
    var p = choose ? ble.choose().then(function () { return ble.connect(pinHint); }) : ble.connect(pinHint);
    p.then(function (info) {
      show($('pin-modal'), false);
      if (devInfo && devInfo.name !== info.name) { lastStatus = null; lastRx = null; devVals = null; activeConds = {}; }
      devInfo = info;
      conn = 'online';
      connErr = '';
      $('up-fw').textContent = info.fw;
      var ssid = P.ssidFromName(info.name);
      $('up-ssid').textContent = ssid || '보드 라벨의 Wi-Fi 이름 (BirdX-OTA-…)';
      show($('btn-copy-ssid'), !!ssid);
      if (fwBeforeUpdate) {
        var changed = fwBeforeUpdate !== info.fw;
        $('up-done-msg').textContent = changed
          ? '펌웨어가 ' + fwBeforeUpdate + ' → ' + info.fw + ' 로 바뀌었습니다.'
          : '펌웨어 버전이 그대로입니다 (' + info.fw + '). 업로드가 끝났는지 확인하세요.';
        $('up-done').className = 'state-box ' + (changed ? 'st-ok' : 'st-warn');
        $('up-done-ico').setAttribute('href', changed ? '#i-ok' : '#i-warn');
        show($('up-done'), true);
        fwBeforeUpdate = null;
      }
      toast('연결되었습니다');
      busy = false;
      render();
      return readSettings();
    }).catch(function (e) {
      show($('pin-modal'), false);
      busy = false;
      if (e && e.name === 'NotFoundError') {          /* chooser cancelled */
        log('장치 선택 취소');
        conn = prev === 'connecting' ? 'none' : prev;
        render();
        return;
      }
      log('연결 실패: ' + window.BirdxBle.errText(e));
      conn = 'error';
      connErr = (e && e.message) || ('알 수 없는 오류 (' + ((e && e.name) || '-') + '). [기록] 메뉴에서 자세한 내용을 확인하세요.');
      render();
    });
  }

  $('btn-connect').addEventListener('click', function () { doConnect(true); });
  $('btn-reconnect').addEventListener('click', function () { doConnect(false); });
  $('btn-disconnect').addEventListener('click', function () { userDisconnect = true; ble.disconnect(); });

  ble.onDisconnect = function () {
    if (conn !== 'online') return;           /* failed attempts are reported by doConnect */
    conn = 'offline';
    if (fwBeforeUpdate) toast('보드가 다시 시작되는 중입니다. 잠시 후 [다시 연결]을 누르세요');
    else if (userDisconnect) toast('연결을 끊었습니다');
    else { toast('연결이 끊어졌습니다'); raise('off', '장치와 연결이 끊어졌습니다'); }
    userDisconnect = false;
    render();
  };

  /* ---------------------------------------------------------------- settings */
  function fmt(d, v) {
    if (d.key === 'run_s' || d.key === 'idle_s') return P.fmtDuration(v);
    if (d.key === 'vol_ble') return v + ' / 30';
    return String(v);
  }

  var SRC_TEXT = { 0: '보드 노브', 1: '이 앱' };
  function fmtDev(d, v) {
    if (d.key === 'vol_src') return SRC_TEXT[v] || String(v);
    if (d.key === 'vol_ble') return String(v);
    return fmt(d, v);
  }

  function renderSettings(readOnly) {
    if (!devVals) return;
    var nDirty = 0;
    P.PARAMS.forEach(function (d) {
      var v = edit[d.id];
      var field = document.querySelector('.field[data-key="' + d.key + '"]');
      var changed = v !== devVals[d.id];
      if (changed) nDirty++;
      field.classList.toggle('changed', changed);
      $('w-' + d.key).textContent = changed ? '장치 값 ' + fmtDev(d, devVals[d.id]) : '';
      show($('w-' + d.key), changed);
      if (d.key === 'vol_src') {
        qsa('.seg-btn').forEach(function (b) {
          var act = Number(b.getAttribute('data-src')) === v;
          b.classList.toggle('active', act);
          b.setAttribute('aria-pressed', act ? 'true' : 'false');
          b.disabled = readOnly;
        });
        return;
      }
      $('v-' + d.key).textContent = fmt(d, v);
      $('r-' + d.key).value = v;
    });
    var knob = edit[0x10] === 0;
    $('field-vol_ble').classList.toggle('disabled', knob);
    qsa('#set-form .btn.step, #set-form input[type=range]').forEach(function (el) {
      var inVol = !!el.closest('#field-vol_ble');
      el.disabled = readOnly || (inVol && knob);
    });
    $('vol-hint').textContent = knob ? '지금은 보드의 볼륨 노브로 조절합니다. "이 앱"을 고르면 여기서 조절할 수 있습니다.'
      : '0 (무음) ~ 30 (최대)';
    $('dirty-msg').textContent = nDirty ? '저장하지 않은 변경 ' + nDirty + '건' : '';
    show($('dirty-msg'), nDirty > 0);
    $('btn-save').disabled = readOnly || !nDirty;
    $('btn-read').disabled = readOnly;
  }

  function setEdit(key, v) {
    var d = P.PARAM_BY_KEY[key];
    v = Math.max(d.min, Math.min(d.max, Math.round(v / d.step) * d.step));
    edit[d.id] = v;
    setMsg('save-msg', '');
    renderSettings(conn !== 'online');
  }

  qsa('.btn.step').forEach(function (b) {
    b.addEventListener('click', function () {
      var key = b.getAttribute('data-key');
      var d = P.PARAM_BY_KEY[key];
      setEdit(key, edit[d.id] + d.step * Number(b.getAttribute('data-dir')));
    });
  });
  ['run_s', 'idle_s', 'vol_ble'].forEach(function (key) {
    $('r-' + key).addEventListener('input', function (ev) { setEdit(key, Number(ev.target.value)); });
  });
  qsa('.seg-btn').forEach(function (b) {
    b.addEventListener('click', function () { setEdit('vol_src', Number(b.getAttribute('data-src'))); });
  });

  function readSettings() {
    setState = 'loading';
    setMsg('save-msg', '');
    renderSettingsView();
    return ble.readUser().then(function (vals) {
      devVals = {};
      P.PARAMS.forEach(function (d) { devVals[d.id] = vals[d.id] !== undefined ? vals[d.id] : d.def; });
      edit = Object.assign({}, devVals);
      setState = 'ready';
      renderSettingsView();
      log('설정 읽음: ' + P.PARAMS.map(function (d) { return d.key + '=' + devVals[d.id]; }).join(', '));
    }).catch(function (e) {
      setState = 'error';
      setErr = e.message;
      renderSettingsView();
      log('설정 읽기 실패: ' + e.message);
    });
  }

  $('btn-read').addEventListener('click', function () { readSettings(); });
  $('btn-read-retry').addEventListener('click', function () { readSettings(); });

  $('btn-save').addEventListener('click', function () {
    var items = [];
    var err = null;
    P.PARAMS.forEach(function (d) {
      if (edit[d.id] !== devVals[d.id]) {
        err = err || P.checkValue(d, edit[d.id]);
        items.push([d.id, edit[d.id]]);
      }
    });
    if (err) { setMsg('save-msg', err, 'err'); return; }
    if (!items.length) return;
    $('btn-save').disabled = true;
    setMsg('save-msg', '저장 중…', 'info');
    ble.writeUser(items).then(function (echo) {
      Object.keys(echo).forEach(function (id) { devVals[id] = echo[id]; });
      items.forEach(function (it) { if (echo[it[0]] === undefined) devVals[it[0]] = it[1]; });
      edit = Object.assign({}, devVals);
      renderSettings(false);
      setMsg('save-msg', '저장했습니다. 동작·대기 시간은 다음 주기부터, 볼륨은 바로 적용됩니다.', 'ok');
      log('설정 저장: ' + items.map(function (it) { return P.PARAM_BY_ID[it[0]].key + '=' + it[1]; }).join(', '));
    }).catch(function (e) {
      setMsg('save-msg', e.message, 'err');
      log('설정 저장 실패: ' + e.message);
      renderSettings(conn !== 'online');
    });
  });

  /* ---------------------------------------------------------------- status */
  ble.onStatus = function (st) {
    lastStatus = st;
    lastRx = new Date();
    if (conn === 'online') checkAlarms(st);
    render();
  };

  /* ---------------------------------------------------------------- FOTA */
  function renderFota(st) {
    var active = st.fota_state !== 0;
    show($('up-active'), active);
    show($('up-idle'), !active);
    if (active) {
      $('up-remain').textContent = P.fmtDuration(st.fota_remain_s);
      $('up-state').textContent = P.FOTA_STATE[st.fota_state] || '';
    }
  }

  $('btn-fota-open').addEventListener('click', function () {
    $('btn-fota-open').disabled = true;
    setMsg('fota-msg', 'Wi-Fi 업데이트 창을 여는 중…', 'info');
    show($('up-done'), false);
    ble.fotaOpen(FOTA_WINDOW_S).then(function () {
      fwBeforeUpdate = devInfo ? devInfo.fw : null;
      setMsg('fota-msg', '보드의 Wi-Fi가 열렸습니다. 아래 순서대로 진행하세요.', 'ok');
      log('FOTA 창 열림 (' + FOTA_WINDOW_S + '초)');
      show($('up-active'), true);
      show($('up-idle'), false);
      requestWakeLock();
    }).catch(function (e) {
      setMsg('fota-msg', '시작 실패: ' + e.message, 'err');
      log('FOTA 시작 실패: ' + e.message);
    }).then(function () { $('btn-fota-open').disabled = false; });
  });

  $('btn-fota-close').addEventListener('click', function () {
    ble.fotaClose().then(function () {
      fwBeforeUpdate = null;
      setMsg('fota-msg', '업데이트를 취소했습니다.', 'info');
      log('FOTA 창 닫음');
    }).catch(function (e) {
      setMsg('fota-msg', '취소 실패: ' + e.message, 'err');
    });
  });

  $('btn-copy-ssid').addEventListener('click', function () {
    var text = $('up-ssid').textContent;
    var done = function () { toast('Wi-Fi 이름을 복사했습니다'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  });
  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    document.body.removeChild(ta);
  }

  /* keep the screen on during the demo (best effort) */
  var wakeLock = null;
  function requestWakeLock() {
    if (!('wakeLock' in navigator) || wakeLock) return;
    navigator.wakeLock.request('screen').then(function (w) {
      wakeLock = w;
      w.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () {});
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && conn === 'online') requestWakeLock();
  });

  /* ---------------------------------------------------------------- clock + stale watchdog (1 s) */
  var wasLagging = false;
  function tick() {
    var t = new Date();
    $('top-clock').textContent = two(t.getHours()) + ':' + two(t.getMinutes());
    $('top-clock').setAttribute('datetime', t.toISOString());
    var lag = lagging();
    if (lag !== wasLagging) {
      wasLagging = lag;
      if (lag) log('상태 수신 지연 (' + STALE_MS / 1000 + '초 이상)');
      render();
    } else if (lag) {
      renderTop();
    }
  }

  /* ---------------------------------------------------------------- start */
  $('app-ver').textContent = 'v' + APP_VERSION;
  qsa('.cr-year').forEach(function (el) { el.textContent = String(new Date().getFullYear()); });
  problem = browserProblem();
  if (problem) {
    $('unsupported-msg').innerHTML = problem;
    show($('unsupported'), true);
  }
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(function (e) { log('오프라인 캐시 등록 실패: ' + e.message); });
  }
  tick();
  setInterval(tick, 1000);
  setView('dashboard');
  log('Bird_X 설정 v' + APP_VERSION + ' 시작');
})();
