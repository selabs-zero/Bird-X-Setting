/* Bird_X 설정 - UI controller (ES2017, no framework) */
(function () {
  'use strict';
  var APP_VERSION = '0.1.1';
  var FOTA_WINDOW_S = 600;
  var P = window.BXP;

  function $(id) { return document.getElementById(id); }
  function qsa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function show(el, on) { el.hidden = !on; }

  /* ---------------------------------------------------------------- log / toast */
  var logLines = [];
  function log(msg) {
    var t = new Date();
    var hh = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ':' + ('0' + t.getSeconds()).slice(-2);
    logLines.push(hh + '  ' + msg);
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
    el.textContent = text || '';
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
  var devInfo = null;
  var devVals = null;     /* values read from the device {id: v} */
  var edit = {};          /* edited values {id: v} */
  var lastStatus = null;
  var fwBeforeUpdate = null;
  var busy = false;
  var problem = null;     /* browser support problem text, or null */

  function setBadge(text, cls) {
    var b = $('conn-badge');
    b.textContent = text;
    b.className = 'badge ' + cls;
  }

  function refreshConn() {
    var on = ble.connected;
    var known = !!ble.device;
    setBadge(on ? '연결됨' : (busy ? '연결 중…' : '연결 안 됨'), on ? 'on' : (busy ? 'busy' : 'off'));
    show($('btn-connect'), !on);
    $('btn-connect').textContent = known ? '다른 장치 연결' : '장치 연결';
    $('btn-connect').className = known ? 'btn big' : 'btn primary big';
    show($('btn-reconnect'), !on && known);
    show($('btn-disconnect'), on);
    show($('conn-help'), !on);
    show($('dev-info'), !!devInfo);
    show($('tabs'), on);
    qsa('.tab-page').forEach(function (p) { show(p, on && p.id === 'tab-' + currentTab); });
    $('btn-connect').disabled = busy || !!problem;
    $('btn-reconnect').disabled = busy || !!problem;
    if (!on) show($('up-active'), false);
    if (!on) show($('up-idle'), true);
  }

  /* ---------------------------------------------------------------- tabs */
  var currentTab = 'settings';
  qsa('.tab').forEach(function (t) {
    t.addEventListener('click', function () {
      currentTab = t.getAttribute('data-tab');
      qsa('.tab').forEach(function (x) { x.classList.toggle('active', x === t); });
      refreshConn();
    });
  });

  /* ---------------------------------------------------------------- connection */
  function pinHint() { show($('pin-modal'), true); }
  $('btn-pin-ok').addEventListener('click', function () { show($('pin-modal'), false); });

  function doConnect(choose) {
    if (busy) return;
    busy = true;
    refreshConn();
    var p = choose ? ble.choose().then(function () { return ble.connect(pinHint); }) : ble.connect(pinHint);
    p.then(function (info) {
      show($('pin-modal'), false);
      devInfo = info;
      $('dev-name').textContent = info.name || 'BirdX';
      $('dev-fw').textContent = info.fw;
      $('dev-hw').textContent = info.hw;
      $('up-fw').textContent = info.fw;
      var ssid = P.ssidFromName(info.name);
      $('up-ssid').textContent = ssid || '보드 라벨의 Wi-Fi 이름 (BirdX-OTA-…)';
      show($('btn-copy-ssid'), !!ssid);
      if (fwBeforeUpdate) {
        var changed = fwBeforeUpdate !== info.fw;
        $('up-done-msg').textContent = changed
          ? '펌웨어가 ' + fwBeforeUpdate + ' → ' + info.fw + ' 로 바뀌었습니다.'
          : '펌웨어 버전이 그대로입니다 (' + info.fw + '). 업로드가 끝났는지 확인하세요.';
        $('up-done').className = 'card ' + (changed ? 'ok' : 'warn');
        show($('up-done'), true);
        fwBeforeUpdate = null;
      }
      toast('연결되었습니다');
      busy = false;
      refreshConn();
      return readSettings();
    }).catch(function (e) {
      show($('pin-modal'), false);
      busy = false;
      refreshConn();
      if (e && e.name === 'NotFoundError') { log('장치 선택 취소'); return; }   /* chooser cancelled */
      log('연결 실패: ' + window.BirdxBle.errText(e));
      toast((e && e.message) || ('연결 실패 (' + ((e && e.name) || '알 수 없는 오류') + ') - 아래 [기록 보기]를 확인하세요'));
    });
  }

  $('btn-connect').addEventListener('click', function () { doConnect(true); });
  $('btn-reconnect').addEventListener('click', function () { doConnect(false); });
  $('btn-disconnect').addEventListener('click', function () { ble.disconnect(); });

  ble.onDisconnect = function () {
    refreshConn();
    if (fwBeforeUpdate) toast('보드가 다시 시작되는 중입니다. 잠시 후 [다시 연결]을 누르세요');
    else toast('연결이 끊어졌습니다');
  };

  /* ---------------------------------------------------------------- settings */
  function fmt(d, v) {
    if (d.key === 'run_s' || d.key === 'idle_s') return P.fmtDuration(v);
    if (d.key === 'vol_ble') return v + ' / 30';
    return String(v);
  }

  function renderSettings() {
    if (!devVals) return;
    P.PARAMS.forEach(function (d) {
      var v = edit[d.id];
      var field = document.querySelector('.field[data-key="' + d.key + '"]');
      field.classList.toggle('changed', v !== devVals[d.id]);
      if (d.key === 'vol_src') {
        qsa('.seg-btn').forEach(function (b) { b.classList.toggle('active', Number(b.getAttribute('data-src')) === v); });
        return;
      }
      $('v-' + d.key).textContent = fmt(d, v);
      $('r-' + d.key).value = v;
    });
    var knob = edit[0x10] === 0;
    $('field-vol_ble').classList.toggle('disabled', knob);
    qsa('#field-vol_ble button, #field-vol_ble input').forEach(function (el) { el.disabled = knob; });
    $('vol-hint').textContent = knob ? '지금은 보드의 볼륨 노브로 조절합니다. "이 앱"을 고르면 여기서 조절할 수 있습니다.'
      : '0 (무음) ~ 30 (최대)';
    var dirty = P.PARAMS.some(function (d) { return edit[d.id] !== devVals[d.id]; });
    $('btn-save').disabled = !dirty;
  }

  function setEdit(key, v) {
    var d = P.PARAM_BY_KEY[key];
    v = Math.max(d.min, Math.min(d.max, Math.round(v / d.step) * d.step));
    edit[d.id] = v;
    setMsg('save-msg', '');
    renderSettings();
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
    setMsg('save-msg', '읽는 중…');
    return ble.readUser().then(function (vals) {
      devVals = {};
      P.PARAMS.forEach(function (d) { devVals[d.id] = vals[d.id] !== undefined ? vals[d.id] : d.def; });
      edit = Object.assign({}, devVals);
      setMsg('save-msg', '');
      renderSettings();
      log('설정 읽음: ' + P.PARAMS.map(function (d) { return d.key + '=' + devVals[d.id]; }).join(', '));
    }).catch(function (e) {
      setMsg('save-msg', '읽기 실패: ' + e.message, 'err');
      log('설정 읽기 실패: ' + e.message);
    });
  }

  $('btn-read').addEventListener('click', function () { readSettings(); });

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
    setMsg('save-msg', '저장 중…');
    ble.writeUser(items).then(function (echo) {
      Object.keys(echo).forEach(function (id) { devVals[id] = echo[id]; });
      items.forEach(function (it) { if (echo[it[0]] === undefined) devVals[it[0]] = it[1]; });
      edit = Object.assign({}, devVals);
      renderSettings();
      setMsg('save-msg', '저장했습니다. 동작·대기 시간은 다음 주기부터, 볼륨은 바로 적용됩니다.', 'ok');
      log('설정 저장: ' + items.map(function (it) { return P.PARAM_BY_ID[it[0]].key + '=' + it[1]; }).join(', '));
    }).catch(function (e) {
      setMsg('save-msg', e.message, 'err');
      log('설정 저장 실패: ' + e.message);
      renderSettings();
    });
  });

  /* ---------------------------------------------------------------- status */
  function renderStatus(st) {
    lastStatus = st;
    $('st-state').textContent = P.CTRL_STATE[st.ctrl_state] || ('상태 ' + st.ctrl_state);
    $('st-remain').textContent = st.remain_s ? '남은 시간 ' + P.fmtDuration(st.remain_s) : '';
    $('st-mode').textContent = P.SYS_MODE[st.sys_mode] || String(st.sys_mode);
    $('st-bat').textContent = (st.bat_mv / 1000).toFixed(2) + ' V' + (st.flags & 0x04 ? ' (저전압 보호 중)' : '');
    $('st-vol').textContent = (st.vol_applied === 0xff ? '-' : st.vol_applied + ' / 30') +
      (st.vol_src ? ' (앱)' : ' (노브)');
    var pir = st.pir_bits;
    $('st-pir').textContent = (pir & 0x30) ? '최근 감지됨' : ((pir & 0x03) ? '감지 중' : '감지 없음');
    $('st-dfp').textContent = (st.flags & 0x01 ? '정상' : '응답 없음') + ' / SD카드 ' + (st.flags & 0x02 ? '정상' : '없음');
    $('st-fota').textContent = (P.FOTA_STATE[st.fota_state] || st.fota_state) +
      (st.fota_state ? ' (' + P.fmtDuration(st.fota_remain_s) + ')' : '');
    renderFota(st);
  }
  ble.onStatus = renderStatus;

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
    setMsg('fota-msg', 'Wi-Fi 업데이트 창을 여는 중…');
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
      setMsg('fota-msg', '업데이트를 취소했습니다.', '');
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
    if (document.visibilityState === 'visible' && ble.connected) requestWakeLock();
  });

  /* ---------------------------------------------------------------- start */
  $('app-ver').textContent = 'v' + APP_VERSION;
  problem = browserProblem();
  if (problem) {
    $('unsupported-msg').innerHTML = problem;
    show($('unsupported'), true);
  }
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(function (e) { log('오프라인 캐시 등록 실패: ' + e.message); });
  }
  refreshConn();
  log('Bird_X 설정 v' + APP_VERSION + ' 시작');
})();
