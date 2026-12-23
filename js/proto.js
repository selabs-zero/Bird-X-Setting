/*
 * Bird_X Config Service protocol (pure JS, no I/O).
 * Mirrors tools/birdx_tool/birdx/protocol.py and components/svc_ble/include/ble_proto.h.
 *
 *  Param request  (Write) : [op][seq][body]   op 0x01 GET, 0x02 SET
 *  Param response (Notify): [op|0x80][seq][result][TLV...]   TLV = [id][len][value LE]
 *  Command (Write)        : [code][seq][payload...]
 *  Result  (Notify)       : [code][seq][result]
 *
 * Only the user parameters (0x01, 0x02, 0x10, 0x11) are handled: a GET/SET of all four
 * fits one 20-byte ATT payload, so the app works at the default MTU (23) on any phone.
 *
 * ES2017, no modules: loaded as a classic script (window.BXP) and by Node tests (module.exports).
 */
(function (root) {
  'use strict';

  var UUID = function (n) {
    return '4ce7' + ('0000' + n.toString(16)).slice(-4) + '-352a-443f-9ae6-3d61d84a4041';
  };

  var P = {};
  P.UUID_SERVICE = UUID(0x0000);
  P.UUID_PARAM = UUID(0x0001);
  P.UUID_STATUS = UUID(0x0002);
  P.UUID_CMD = UUID(0x0003);
  P.UUID_RESULT = UUID(0x0004);
  /* 16-bit SIG UUIDs written out in full: some iOS Web BLE browsers (Bluefy) reject numeric aliases */
  var SIG = function (n) { return '0000' + n.toString(16) + '-0000-1000-8000-00805f9b34fb'; };
  P.DIS_SERVICE = SIG(0x180a);
  P.DIS_MODEL = SIG(0x2a24);
  P.DIS_FW = SIG(0x2a26);
  P.DIS_HW = SIG(0x2a27);
  P.NAME_PREFIX = 'BirdX-';
  P.OTA_SSID_PREFIX = 'BirdX-OTA-';
  P.OTA_URL = 'http://192.168.4.1/';

  P.OP_GET = 0x01;
  P.OP_SET = 0x02;
  P.OP_RESP = 0x80;
  P.OP_LAST = 0x40;

  P.CMD_FOTA_OPEN = 0x03;
  P.CMD_FOTA_CLOSE = 0x04;
  P.FOTA_OPEN_S_MAX = 600;

  P.RES_TEXT = {
    0x00: '성공',
    0x01: '알 수 없는 항목',
    0x02: '허용 범위를 벗어난 값',
    0x03: '설정 조합 오류',
    0x04: '길이 오류',
    0x05: '읽기 전용 항목',
    0x06: '지금 상태에서는 할 수 없습니다',
    0x07: '저장 실패',
    0x08: '장치가 바쁩니다',
  };
  P.resText = function (code) {
    return P.RES_TEXT[code] || ('오류 코드 0x' + ('0' + code.toString(16)).slice(-2).toUpperCase());
  };

  /* user parameters (same id/type/range as param_table.c) */
  P.PARAMS = [
    { id: 0x01, key: 'run_s', size: 2, min: 10, max: 3600, def: 150, step: 10, label: '동작 시간', unit: '초' },
    { id: 0x02, key: 'idle_s', size: 2, min: 10, max: 7200, def: 240, step: 10, label: '대기 시간', unit: '초' },
    { id: 0x10, key: 'vol_src', size: 1, min: 0, max: 1, def: 0, step: 1, label: '볼륨 조절 방식', unit: '' },
    { id: 0x11, key: 'vol_ble', size: 1, min: 0, max: 30, def: 20, step: 1, label: '앱 볼륨', unit: '단계' },
  ];
  P.PARAM_BY_ID = {};
  P.PARAM_BY_KEY = {};
  P.PARAMS.forEach(function (d) { P.PARAM_BY_ID[d.id] = d; P.PARAM_BY_KEY[d.key] = d; });
  P.USER_IDS = P.PARAMS.map(function (d) { return d.id; });

  P.CTRL_STATE = {
    0: '정지', 1: '동작 준비', 2: '동작 중 (레이저)', 3: '동작 중 (LED)',
    4: '대기 준비', 5: '센서 안정화', 6: '감지 대기',
  };
  P.SYS_MODE = { 0: '부팅 중', 1: '정상', 2: '배터리 부족', 3: '펌웨어 업데이트', 4: '고장' };
  P.FOTA_STATE = { 0: '꺼짐', 1: 'Wi-Fi 열림', 2: '휴대폰 연결됨', 3: '업로드 중' };

  function ProtocolError(msg) {
    var e = new Error(msg);
    e.name = 'ProtocolError';
    return e;
  }
  P.ProtocolError = ProtocolError;

  function u8(b) { return b instanceof Uint8Array ? b : new Uint8Array(b.buffer ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b); }
  P.toBytes = u8;

  P.checkValue = function (d, v) {
    if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) return '정수가 아닙니다';
    if (v < d.min || v > d.max) return d.label + ' 범위는 ' + d.min + '~' + d.max + ' 입니다';
    return null;
  };

  P.encodeTlv = function (items) {
    var out = [];
    items.forEach(function (it) {
      var d = P.PARAM_BY_ID[it[0]];
      if (!d) throw ProtocolError('unknown id ' + it[0]);
      var err = P.checkValue(d, it[1]);
      if (err) throw ProtocolError(err);
      out.push(d.id, d.size);
      for (var i = 0; i < d.size; i++) out.push((it[1] >>> (8 * i)) & 0xff);
    });
    return out;
  };

  P.decodeTlv = function (body) {
    var out = [];
    var i = 0;
    while (i < body.length) {
      if (i + 2 > body.length) throw ProtocolError('TLV header truncated');
      var id = body[i], ln = body[i + 1];
      i += 2;
      if (i + ln > body.length) throw ProtocolError('TLV value truncated');
      var v = 0;
      for (var k = ln - 1; k >= 0; k--) v = v * 256 + body[i + k];
      out.push([id, v]);
      i += ln;
    }
    return out;
  };

  P.buildGet = function (seq, ids) {
    return new Uint8Array([P.OP_GET, seq & 0xff].concat(ids));
  };

  P.buildSet = function (seq, items) {
    if (!items.length) throw ProtocolError('SET without items');
    return new Uint8Array([P.OP_SET, seq & 0xff].concat(P.encodeTlv(items)));
  };

  P.buildCmd = function (code, seq, payload) {
    return new Uint8Array([code & 0xff, seq & 0xff].concat(payload || []));
  };

  P.cmdFotaOpen = function (seq, seconds) {
    seconds = seconds || 0;
    if (seconds < 0 || seconds > P.FOTA_OPEN_S_MAX) throw ProtocolError('FOTA open 0..600 s');
    return P.buildCmd(P.CMD_FOTA_OPEN, seq, seconds ? [seconds & 0xff, seconds >> 8] : []);
  };

  P.parseParamFrame = function (raw) {
    var f = u8(raw);
    if (f.length < 3) throw ProtocolError('param frame < 3 bytes');
    if (!(f[0] & P.OP_RESP)) throw ProtocolError('not a response');
    return {
      op: f[0] & 0x3f, seq: f[1], result: f[2], last: !!(f[0] & P.OP_LAST),
      items: P.decodeTlv(f.subarray(3)),
    };
  };

  P.parseResult = function (raw) {
    var f = u8(raw);
    if (f.length < 3) throw ProtocolError('result frame < 3 bytes');
    return { code: f[0], seq: f[1], result: f[2] };
  };

  /* birdx_status_t, 17 bytes little endian */
  P.parseStatus = function (raw) {
    var f = u8(raw);
    if (f.length < 17) throw ProtocolError('status ' + f.length + ' bytes (17 expected)');
    var dv = new DataView(f.buffer, f.byteOffset, f.byteLength);
    return {
      sys_mode: dv.getUint8(0),
      ctrl_state: dv.getUint8(1),
      remain_s: dv.getUint16(2, true),
      bat_mv: dv.getUint16(4, true) * 10,
      adc_temp_mv: dv.getUint16(6, true),
      chip_c: dv.getInt8(8),
      vol_applied: dv.getUint8(9),
      knob_step: dv.getUint8(10),
      vol_src: dv.getUint8(11),
      pir_bits: dv.getUint8(12),
      fota_state: dv.getUint8(13),
      fota_remain_s: dv.getUint16(14, true),
      flags: dv.getUint8(16),
    };
  };

  /* Wi-Fi SSID of the FOTA AP: BirdX-OTA-<MAC suffix>. The BLE name carries the same suffix
     unless a custom dev_name was set; then the SSID is only on the board label. */
  P.ssidFromName = function (name) {
    var m = /^BirdX-([0-9A-Fa-f]{6})$/.exec(name || '');
    return m ? P.OTA_SSID_PREFIX + m[1].toUpperCase() : null;
  };

  P.fmtDuration = function (s) {
    if (s < 60) return s + '초';
    var m = Math.floor(s / 60), r = s % 60;
    return m + '분' + (r ? ' ' + r + '초' : '');
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = P;
  else root.BXP = P;
})(this);
