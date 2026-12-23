/*
 * Web Bluetooth client for the Bird_X Config Service.
 *
 * - All GATT operations go through one queue: Android Chrome rejects a second operation
 *   while one is in progress ("GATT operation already in progress").
 * - Pairing: the device is DisplayOnly + LE Secure Connections + MITM. Web Bluetooth has no
 *   pairing API; the first read of a protected characteristic makes the phone's OS show its
 *   PIN dialog. That read may fail while the user is typing, so it is retried (secureRetry).
 * - Only writeValue() / startNotifications() / readValue() are used (supported by Chrome
 *   Android and Bluefy on iOS).
 */
(function (root) {
  'use strict';
  var P = root.BXP;

  function BleError(msg) {
    var e = new Error(msg);
    e.name = 'BleError';
    return e;
  }

  /* error text for the log: some browsers reject with an empty message */
  function errText(e) {
    if (!e) return '알 수 없는 오류';
    var t = (e.name || 'Error') + (e.message ? ': ' + e.message : '');
    return t;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function withTimeout(promise, ms, msg) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(BleError(msg)); }, ms);
      promise.then(function (v) { clearTimeout(t); resolve(v); },
        function (e) { clearTimeout(t); reject(e); });
    });
  }

  function BirdxBle(log) {
    this.log = log || function () {};
    this.device = null;
    this.server = null;
    this.ch = {};
    this.seq = 0;
    this.queue = Promise.resolve();
    this.paramWait = null;          /* {op, seq, resolve, reject} */
    this.cmdWait = {};              /* key code:seq -> {resolve, reject} */
    this.onStatus = null;
    this.onDisconnect = null;
    this._onDisc = this._handleDisconnect.bind(this);
  }

  BirdxBle.supported = function () {
    return !!(typeof navigator !== 'undefined' && navigator.bluetooth && navigator.bluetooth.requestDevice);
  };

  BirdxBle.prototype._nextSeq = function () {
    this.seq = (this.seq + 1) & 0xff;
    if (this.seq === 0) this.seq = 1;   /* firmware answers malformed commands with seq 0 */
    return this.seq;
  };

  /* serialize every GATT operation */
  BirdxBle.prototype._op = function (fn) {
    var run = this.queue.then(fn, fn);
    this.queue = run.then(function () {}, function () {});
    return run;
  };

  Object.defineProperty(BirdxBle.prototype, 'connected', {
    get: function () { return !!(this.device && this.device.gatt && this.device.gatt.connected && this.ch.param); },
  });

  /* Shows the browser's device chooser. Must be called from a user gesture (button click). */
  BirdxBle.prototype.choose = function () {
    var self = this;
    var opts = {
      filters: [{ namePrefix: P.NAME_PREFIX }, { services: [P.UUID_SERVICE] }],
      optionalServices: [P.UUID_SERVICE, P.DIS_SERVICE],
    };
    var req;
    try { req = navigator.bluetooth.requestDevice(opts); } catch (e) { req = Promise.reject(e); }
    return req.catch(function (e) {
      /* chooser cancelled / nothing found / permission: report as is */
      if (!e || e.name === 'NotFoundError' || e.name === 'SecurityError' || e.name === 'NotAllowedError') throw e;
      /* the browser rejected the filter options (seen on some iOS Web BLE browsers): show every device */
      self.log('장치 검색 조건 오류(' + errText(e) + ') - 전체 장치 목록으로 다시 시도');
      return navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: opts.optionalServices });
    }).then(function (dev) {
      if (self.device && self.device !== dev) self.device.removeEventListener('gattserverdisconnected', self._onDisc);
      self.device = dev;
      dev.addEventListener('gattserverdisconnected', self._onDisc);
      return dev;
    });
  };

  BirdxBle.prototype._handleDisconnect = function () {
    this.log('BLE 연결이 끊어졌습니다');
    this.ch = {};
    this.server = null;
    var err = BleError('연결이 끊어졌습니다');
    if (this.paramWait) { this.paramWait.reject(err); this.paramWait = null; }
    var w = this.cmdWait;
    this.cmdWait = {};
    Object.keys(w).forEach(function (k) { w[k].reject(err); });
    if (this.onDisconnect) this.onDisconnect();
  };

  /* Connects to the chosen device. onPairHint() is called when the PIN dialog is expected. */
  BirdxBle.prototype.connect = function (onPairHint) {
    var self = this;
    if (!self.device) return Promise.reject(BleError('장치를 먼저 선택하세요'));
    var info = { name: self.device.name || '', model: '?', fw: '?', hw: '?' };

    return self._gattConnect(3).then(function (server) {
      self.server = server;
      return server.getPrimaryService(P.UUID_SERVICE).catch(function () {
        throw BleError('Bird_X 장치가 아닙니다 (설정 서비스 없음)');
      });
    }).then(function (svc) {
      return Promise.all([
        svc.getCharacteristic(P.UUID_PARAM), svc.getCharacteristic(P.UUID_STATUS),
        svc.getCharacteristic(P.UUID_CMD), svc.getCharacteristic(P.UUID_RESULT),
      ]);
    }).then(function (c) {
      self.ch = { param: c[0], status: c[1], cmd: c[2], result: c[3] };
      return self._readInfo(info);
    }).then(function () {
      /* first protected access -> OS pairing dialog when not bonded yet */
      return self._secureRetry(function () { return self.ch.status.readValue(); }, onPairHint);
    }).then(function (v) {
      self._emitStatus(v);
      return self._startNotify();
    }).then(function () {
      self.log('연결됨: ' + info.name + ' / FW ' + info.fw + ' / HW ' + info.hw);
      return info;
    }).catch(function (e) {
      self.disconnect();
      throw e;
    });
  };

  BirdxBle.prototype._gattConnect = function (tries) {
    var self = this;
    var attempt = 0;
    function once() {
      attempt++;
      return withTimeout(self.device.gatt.connect(), 15000, '연결 시간 초과').catch(function (e) {
        self.log('연결 시도 ' + attempt + '/' + tries + ' 실패: ' + e.message);
        if (attempt >= tries) throw BleError('연결 실패 - 보드 전원과 거리를 확인하세요 (' + e.message + ')');
        return sleep(1000).then(once);
      });
    }
    return once();
  };

  BirdxBle.prototype._readInfo = function (info) {
    var self = this;
    var dec = new TextDecoder();
    return self.server.getPrimaryService(P.DIS_SERVICE).then(function (dis) {
      function rd(uuid, key) {
        return self._op(function () {
          return dis.getCharacteristic(uuid).then(function (c) { return c.readValue(); });
        }).then(function (v) { info[key] = dec.decode(v); }, function () {});
      }
      return rd(P.DIS_MODEL, 'model').then(function () { return rd(P.DIS_FW, 'fw'); })
        .then(function () { return rd(P.DIS_HW, 'hw'); });
    }).catch(function () {});
  };

  /* retry a protected operation while the user enters the PIN (up to ~45 s) */
  BirdxBle.prototype._secureRetry = function (fn, onPairHint) {
    var self = this;
    var attempt = 0, max = 15;
    function once() {
      attempt++;
      return self._op(fn).catch(function (e) {
        if (!self.device.gatt.connected) throw BleError('연결이 끊어졌습니다 - PIN이 틀렸거나 입력 시간이 지났을 수 있습니다');
        if (attempt === 1 && onPairHint) onPairHint();
        if (attempt >= max) throw BleError('보안 연결 실패 - 휴대폰 블루투스 설정에서 이 장치를 삭제한 뒤 다시 연결하세요');
        self.log('보안 연결 대기 중... (' + e.message + ')');
        return sleep(3000).then(once);
      });
    }
    return once();
  };

  BirdxBle.prototype._startNotify = function () {
    var self = this;
    var subs = [
      [self.ch.param, self._onParam.bind(self)],
      [self.ch.result, self._onResult.bind(self)],
      [self.ch.status, function (ev) { self._emitStatus(ev.target.value); }],
    ];
    return subs.reduce(function (p, s) {
      return p.then(function () {
        s[0].addEventListener('characteristicvaluechanged', s[1]);
        return self._secureRetry(function () { return s[0].startNotifications(); });
      });
    }, Promise.resolve());
  };

  BirdxBle.prototype._emitStatus = function (dv) {
    try {
      var st = P.parseStatus(dv);
      if (this.onStatus) this.onStatus(st);
    } catch (e) {
      this.log('상태 해석 오류: ' + e.message);
    }
  };

  BirdxBle.prototype._onParam = function (ev) {
    var r;
    try { r = P.parseParamFrame(ev.target.value); } catch (e) { this.log('응답 해석 오류: ' + e.message); return; }
    var w = this.paramWait;
    if (!w || w.op !== r.op || w.seq !== r.seq) { this.log('예상하지 않은 응답 (op ' + r.op + ', seq ' + r.seq + ')'); return; }
    this.paramWait = null;
    w.resolve(r);
  };

  BirdxBle.prototype._onResult = function (ev) {
    var r;
    try { r = P.parseResult(ev.target.value); } catch (e) { this.log('결과 해석 오류: ' + e.message); return; }
    var key = r.code + ':' + r.seq;
    var w = this.cmdWait[key];
    if (!w && r.seq === 0) {
      /* malformed-command answers carry seq 0: match the pending command with this code */
      var prefix = r.code + ':';
      key = Object.keys(this.cmdWait).filter(function (k) { return k.indexOf(prefix) === 0; })[0];
      w = key ? this.cmdWait[key] : null;
    }
    if (!w) { this.log('예상하지 않은 명령 결과 (0x' + r.code.toString(16) + ')'); return; }
    delete this.cmdWait[key];
    w.resolve(r.result);
  };

  BirdxBle.prototype._require = function () {
    if (!this.connected) throw BleError('장치가 연결되어 있지 않습니다');
  };

  BirdxBle.prototype._paramTxn = function (op, build) {
    var self = this;
    return self._op(function () {
      self._require();
      var seq = self._nextSeq();
      var done = new Promise(function (resolve, reject) {
        self.paramWait = { op: op, seq: seq, resolve: resolve, reject: reject };
      });
      return self.ch.param.writeValue(build(seq)).then(function () {
        return withTimeout(done, 5000, '장치 응답 시간 초과');
      }).catch(function (e) {
        self.paramWait = null;
        throw e;
      });
    });
  };

  /* -> {id: value} for the user parameters */
  BirdxBle.prototype.readUser = function () {
    return this._paramTxn(P.OP_GET, function (seq) { return P.buildGet(seq, P.USER_IDS); }).then(function (r) {
      if (r.result !== 0) throw BleError('읽기 실패: ' + P.resText(r.result));
      var out = {};
      r.items.forEach(function (it) { out[it[0]] = it[1]; });
      return out;
    });
  };

  /* items = [[id, value], ...] -> echoed {id: value} */
  BirdxBle.prototype.writeUser = function (items) {
    return this._paramTxn(P.OP_SET, function (seq) { return P.buildSet(seq, items); }).then(function (r) {
      if (r.result !== 0) throw BleError('저장 실패: ' + P.resText(r.result));
      var out = {};
      r.items.forEach(function (it) { out[it[0]] = it[1]; });
      return out;
    });
  };

  BirdxBle.prototype.command = function (code, build) {
    var self = this;
    return self._op(function () {
      self._require();
      var seq = self._nextSeq();
      var key = code + ':' + seq;
      var done = new Promise(function (resolve, reject) { self.cmdWait[key] = { resolve: resolve, reject: reject }; });
      return self.ch.cmd.writeValue(build ? build(seq) : P.buildCmd(code, seq)).then(function () {
        return withTimeout(done, 5000, '명령 응답 시간 초과');
      }).then(function (res) {
        if (res !== 0) throw BleError(P.resText(res));
        return res;
      }).catch(function (e) {
        delete self.cmdWait[key];
        throw e;
      });
    });
  };

  BirdxBle.prototype.fotaOpen = function (seconds) {
    return this.command(P.CMD_FOTA_OPEN, function (seq) { return P.cmdFotaOpen(seq, seconds); });
  };

  BirdxBle.prototype.fotaClose = function () {
    return this.command(P.CMD_FOTA_CLOSE);
  };

  BirdxBle.prototype.disconnect = function () {
    if (this.device && this.device.gatt && this.device.gatt.connected) {
      try { this.device.gatt.disconnect(); } catch (e) { /* ignore */ }
    }
  };

  BirdxBle.errText = errText;
  root.BirdxBle = BirdxBle;
})(this);
