import { Capacitor } from '@capacitor/core';
import { BleClient, ScanMode } from '@capacitor-community/bluetooth-le';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { StatusBar, Style } from '@capacitor/status-bar';
import { App } from '@capacitor/app';

const KNOWN_DEVICES_LS_KEY = 'skyrc_android_ble_known_devices_v1';

function normalizeUuid(u) {
  if (typeof u === 'number') {
    return `0000${u.toString(16).toLowerCase().padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
  }
  const s = String(u || '').trim().toLowerCase().replace(/^0x/, '');
  if (/^[0-9a-f]{4}$/.test(s)) {
    return `0000${s}-0000-1000-8000-00805f9b34fb`;
  }
  if (/^[0-9a-f]{8}$/.test(s)) {
    return `${s}-0000-1000-8000-00805f9b34fb`;
  }
  return s;
}

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data || []);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadKnownDevices() {
  try {
    const raw = localStorage.getItem(KNOWN_DEVICES_LS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveKnownDevice(id, name) {
  if (!id) return;
  try {
    const list = loadKnownDevices().filter((d) => d && d.id !== id);
    list.unshift({ id, name: name || 'SkyRC BLE', lastSeen: Date.now() });
    localStorage.setItem(KNOWN_DEVICES_LS_KEY, JSON.stringify(list.slice(0, 24)));
  } catch (_) {}
}

let bleInitPromise = null;
async function ensureBleReady() {
  if (!bleInitPromise) {
    bleInitPromise = BleClient.initialize({ androidNeverForLocation: true }).catch((err) => {
      bleInitPromise = null;
      throw err;
    });
  }
  await bleInitPromise;

  try {
    const enabled = await BleClient.isEnabled();
    if (!enabled) {
      await BleClient.requestEnable();
    }
  } catch (err) {
    throw new Error(`請先開啟手機藍牙 (Bluetooth disabled): ${err?.message || err}`);
  }
}

class SimpleEventTarget {
  constructor() {
    this._listeners = new Map();
  }
  addEventListener(type, fn) {
    if (typeof fn !== 'function') return;
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    const set = this._listeners.get(type);
    if (set) set.delete(fn);
  }
  _dispatch(type, eventObj) {
    const set = this._listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(eventObj);
      } catch (e) {
        console.error('[CapacitorBLE] listener error:', e);
      }
    }
  }
}

class NativeGattCharacteristic extends SimpleEventTarget {
  constructor(server, serviceUuid, rawChar) {
    super();
    this._server = server;
    this._deviceId = server.device.id;
    this._serviceUuid = normalizeUuid(serviceUuid);
    this.uuid = normalizeUuid(rawChar.uuid);
    const p = rawChar.properties || {};
    this.properties = {
      broadcast: !!p.broadcast,
      read: !!p.read,
      writeWithoutResponse: !!p.writeWithoutResponse,
      write: !!p.write,
      notify: !!p.notify,
      indicate: !!p.indicate,
      authenticatedSignedWrites: !!p.authenticatedSignedWrites,
    };
    this.value = null;
    this._notifying = false;
  }

  async startNotifications() {
    await BleClient.startNotifications(
      this._deviceId,
      this._serviceUuid,
      this.uuid,
      (dataView) => {
        this.value = dataView;
        this._dispatch('characteristicvaluechanged', { target: this });
      }
    );
    this._notifying = true;
    return this;
  }

  async stopNotifications() {
    this._notifying = false;
    try {
      await BleClient.stopNotifications(this._deviceId, this._serviceUuid, this.uuid);
    } catch (_) {}
    return this;
  }

  async readValue() {
    const dv = await BleClient.read(this._deviceId, this._serviceUuid, this.uuid);
    this.value = dv;
    return dv;
  }

  async _writeChunked(bufferSource, withoutResponse) {
    const bytes = toUint8Array(bufferSource);
    const maxChunk = this._server._maxWriteBytes || 20;
    const writeFn = withoutResponse ? BleClient.writeWithoutResponse : BleClient.write;

    if (bytes.byteLength <= maxChunk) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      await writeFn.call(BleClient, this._deviceId, this._serviceUuid, this.uuid, dv);
      return;
    }

    for (let offset = 0; offset < bytes.byteLength; offset += maxChunk) {
      const slice = bytes.subarray(offset, Math.min(offset + maxChunk, bytes.byteLength));
      const copy = new Uint8Array(slice);
      const dv = new DataView(copy.buffer, 0, copy.byteLength);
      await writeFn.call(BleClient, this._deviceId, this._serviceUuid, this.uuid, dv);
      if (offset + maxChunk < bytes.byteLength) {
        await sleep(15);
      }
    }
  }

  async writeValueWithoutResponse(bufferSource) {
    await this._writeChunked(bufferSource, true);
  }

  async writeValue(bufferSource) {
    await this._writeChunked(bufferSource, false);
  }

  async writeValueWithResponse(bufferSource) {
    await this._writeChunked(bufferSource, false);
  }
}

class NativeGattService {
  constructor(server, rawSvc) {
    this._server = server;
    this.uuid = normalizeUuid(rawSvc.uuid);
    this._chars = (rawSvc.characteristics || []).map(
      (c) => new NativeGattCharacteristic(server, this.uuid, c)
    );
  }

  async getCharacteristics() {
    return this._chars;
  }

  async getCharacteristic(uuid) {
    const target = normalizeUuid(uuid);
    const found = this._chars.find((c) => c.uuid === target);
    if (!found) {
      throw new DOMException(`Characteristic ${target} not found`, 'NotFoundError');
    }
    return found;
  }
}

class NativeGattServer {
  constructor(device) {
    this.device = device;
    this.connected = false;
    this._services = [];
    this._maxWriteBytes = 20;
  }

  _handleDisconnect() {
    if (!this.connected) return;
    this.connected = false;
    this._services = [];
    this.device._dispatch('gattserverdisconnected', { target: this.device });
  }

  async connect() {
    await ensureBleReady();
    if (this.connected && this._services.length) return this;

    await BleClient.connect(
      this.device.id,
      () => {
        this._handleDisconnect();
      },
      { timeout: 15000 }
    );

    this.connected = true;

    try {
      const mtu = await BleClient.getMtu(this.device.id);
      if (typeof mtu === 'number' && mtu >= 23) {
        this._maxWriteBytes = Math.max(20, mtu - 3);
      }
    } catch (_) {
      this._maxWriteBytes = 20;
    }

    const rawServices = await BleClient.getServices(this.device.id);
    this._services = (rawServices || []).map((s) => new NativeGattService(this, s));
    return this;
  }

  disconnect() {
    const wasConnected = this.connected;
    this.connected = false;
    this._services = [];
    BleClient.disconnect(this.device.id).catch(() => {});
    if (wasConnected) {
      setTimeout(() => {
        this.device._dispatch('gattserverdisconnected', { target: this.device });
      }, 0);
    }
  }

  async getPrimaryServices() {
    if (!this.connected) throw new Error('GATT Server is disconnected');
    if (!this._services.length) {
      const rawServices = await BleClient.getServices(this.device.id);
      this._services = (rawServices || []).map((s) => new NativeGattService(this, s));
    }
    return this._services;
  }

  async getPrimaryService(uuid) {
    const target = normalizeUuid(uuid);
    const svcs = await this.getPrimaryServices();
    const found = svcs.find((s) => s.uuid === target);
    if (!found) {
      throw new DOMException(`Service ${target} not found`, 'NotFoundError');
    }
    return found;
  }
}

class NativeBleDevice extends SimpleEventTarget {
  constructor(id, name) {
    super();
    this.id = id;
    this.name = name || 'SkyRC BLE';
    this.gatt = new NativeGattServer(this);
  }
}

const deviceCache = new Map();
function getOrCreateDevice(id, name) {
  let dev = deviceCache.get(id);
  if (!dev) {
    dev = new NativeBleDevice(id, name);
    deviceCache.set(id, dev);
  } else if (name && (!dev.name || dev.name === 'SkyRC BLE')) {
    dev.name = name;
  }
  return dev;
}

function isLikelySkyRcDevice(name, uuids) {
  if (name && /charger|skyrc|nc3000|mc5000|mc3000|b6|d200/i.test(name)) return true;
  if (Array.isArray(uuids)) {
    return uuids.some((u) => {
      const n = normalizeUuid(u);
      return n.includes('0000ffe0') || n.includes('0000ff00') || n.includes('0000fff0');
    });
  }
  return false;
}

let activeScannerCloseFn = null;

function t(zh, en) {
  if (typeof window.tr === 'function') {
    try {
      return window.tr(zh, en);
    } catch (_) {}
  }
  return zh;
}

function openNativeBlePickerModal() {
  return new Promise(async (resolve, reject) => {
    try {
      await ensureBleReady();
    } catch (err) {
      reject(err);
      return;
    }

    const foundMap = new Map();
    let showAll = false;
    let scanning = false;
    let scanTimer = null;
    let settled = false;

    const rootZoom = parseFloat(document.documentElement.style.zoom) || 1;
    const inverseZoomCss = rootZoom !== 1 ? `zoom:${(1 / rootZoom).toFixed(4)};` : '';

    const backdrop = document.createElement('div');
    backdrop.id = 'nativeBleScannerBackdrop';
    backdrop.style.cssText = [
      'position:fixed;inset:0;z-index:9999;background:rgba(4,7,13,0.82);',
      'backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;',
      'padding:calc(16px + env(safe-area-inset-top, 0px)) 16px calc(16px + env(safe-area-inset-bottom, 0px)) 16px;',
      inverseZoomCss,
    ].join('');

    const card = document.createElement('div');
    card.style.cssText = [
      'width:100%;max-width:440px;max-height:82vh;display:flex;flex-direction:column;',
      'background:#0c1018;border:1px solid #34486b;border-radius:14px;',
      'box-shadow:0 20px 50px rgba(0,0,0,0.65);overflow:hidden;color:#ecf2fc;',
      'font-family:-apple-system,BlinkMacSystemFont,Roboto,sans-serif;',
    ].join('');

    const header = document.createElement('div');
    header.style.cssText =
      'padding:14px 16px;border-bottom:1px solid #222e45;display:flex;align-items:center;justify-content:space-between;gap:8px;';
    header.innerHTML = `
      <div>
        <div style="font-weight:800;font-size:14px;color:#00e5ff;">${t('選擇 SkyRC BLE 叉電器', 'Select SkyRC BLE Charger')}</div>
        <div id="nativeBleScanStatus" style="font-size:11px;color:#9eb0ce;margin-top:2px;">${t('正在掃描附近藍牙裝置...', 'Scanning nearby BLE devices...')}</div>
      </div>
      <button id="nativeBleBtnClose" type="button" style="background:#192233;border:1px solid #34486b;color:#ecf2fc;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer;">${t('取消', 'Cancel')}</button>
    `;

    const toolbar = document.createElement('div');
    toolbar.style.cssText =
      'padding:8px 16px;border-bottom:1px solid #222e45;display:flex;align-items:center;justify-content:space-between;gap:8px;background:#121824;';
    toolbar.innerHTML = `
      <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:#9eb0ce;cursor:pointer;">
        <input id="nativeBleShowAll" type="checkbox" style="accent-color:#00e5ff;" />
        ${t('顯示全部藍牙裝置（含無名稱）', 'Show all BLE devices (incl. unnamed)')}
      </label>
      <button id="nativeBleBtnRescan" type="button" style="background:rgba(0,229,255,0.14);border:1px solid rgba(0,229,255,0.45);color:#00e5ff;border-radius:7px;padding:4px 10px;font-size:11.5px;font-weight:700;cursor:pointer;">${t('重新掃描', 'Rescan')}</button>
    `;

    const listEl = document.createElement('div');
    listEl.style.cssText = 'padding:10px 12px;overflow-y:auto;flex:1;min-height:180px;';

    card.appendChild(header);
    card.appendChild(toolbar);
    card.appendChild(listEl);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const statusEl = header.querySelector('#nativeBleScanStatus');
    const btnClose = header.querySelector('#nativeBleBtnClose');
    const chkShowAll = toolbar.querySelector('#nativeBleShowAll');
    const btnRescan = toolbar.querySelector('#nativeBleBtnRescan');

    async function stopScanSafe() {
      if (scanTimer) {
        clearTimeout(scanTimer);
        scanTimer = null;
      }
      if (scanning) {
        scanning = false;
        try {
          await BleClient.stopLEScan();
        } catch (_) {}
      }
      if (statusEl && !settled) {
        statusEl.textContent = t(
          `掃描完成 · 已找到 ${foundMap.size} 個裝置`,
          `Scan complete · ${foundMap.size} device(s) found`
        );
      }
    }

    async function cleanup() {
      activeScannerCloseFn = null;
      await stopScanSafe();
      if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    }

    async function cancelPicker() {
      if (settled) return;
      settled = true;
      await cleanup();
      reject(new DOMException('User cancelled the requestDevice() chooser.', 'NotFoundError'));
    }

    activeScannerCloseFn = cancelPicker;

    function renderList() {
      const items = Array.from(foundMap.values())
        .filter((item) => showAll || item.isSkyRc || !!item.name)
        .sort((a, b) => {
          if (a.isSkyRc !== b.isSkyRc) return a.isSkyRc ? -1 : 1;
          return (b.rssi ?? -120) - (a.rssi ?? -120);
        });

      if (!items.length) {
        listEl.innerHTML = `
          <div style="text-align:center;padding:34px 12px;color:#627494;font-size:12px;line-height:1.6;">
            ${scanning
              ? t('正在搜尋 #Charger / SkyRC BLE 裝置...', 'Searching for #Charger / SkyRC BLE devices...')
              : t('未找到藍牙裝置，請確認叉電器已開機並按「重新掃描」', 'No BLE devices found. Ensure charger is powered on and tap "Rescan".')}
          </div>
        `;
        return;
      }

      listEl.innerHTML = '';
      for (const item of items) {
        const row = document.createElement('button');
        row.type = 'button';
        row.style.cssText = [
          'width:100%;text-align:left;background:#121824;border:1px solid ' +
            (item.isSkyRc ? 'rgba(0,229,255,0.45)' : '#222e45') +
            ';',
          'border-radius:10px;padding:10px 12px;margin-bottom:8px;cursor:pointer;',
          'display:flex;align-items:center;justify-content:space-between;gap:10px;color:#ecf2fc;',
        ].join('');

        const displayName = item.name || '(Unnamed BLE Device)';
        const rssiText = typeof item.rssi === 'number' ? `${item.rssi} dBm` : '';
        const badgeHtml = item.isSkyRc
          ? '<span style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:99px;background:rgba(0,229,255,0.16);border:1px solid rgba(0,229,255,0.45);color:#00e5ff;margin-left:6px;">SkyRC</span>'
          : '';

        const left = document.createElement('div');
        left.style.cssText = 'min-width:0;';
        const titleDiv = document.createElement('div');
        titleDiv.style.cssText = 'font-weight:700;font-size:13px;display:flex;align-items:center;flex-wrap:wrap;';
        titleDiv.textContent = displayName;
        if (badgeHtml) titleDiv.insertAdjacentHTML('beforeend', badgeHtml);

        const subDiv = document.createElement('div');
        subDiv.style.cssText =
          'font-family:monospace;font-size:11px;color:#9eb0ce;margin-top:3px;word-break:break-all;';
        subDiv.textContent = item.id;

        left.appendChild(titleDiv);
        left.appendChild(subDiv);

        const right = document.createElement('div');
        right.style.cssText =
          'font-family:monospace;font-size:11.5px;color:#00f59b;white-space:nowrap;font-weight:700;';
        right.textContent = rssiText;

        row.appendChild(left);
        row.appendChild(right);

        row.addEventListener('click', async () => {
          if (settled) return;
          settled = true;
          await cleanup();
          saveKnownDevice(item.id, item.name || 'SkyRC BLE');
          resolve(getOrCreateDevice(item.id, item.name || 'SkyRC BLE'));
        });

        listEl.appendChild(row);
      }
    }

    async function startScan() {
      await stopScanSafe();
      scanning = true;
      statusEl.textContent = t('正在掃描附近 BLE 叉電器...', 'Scanning nearby BLE chargers...');
      renderList();

      try {
        await BleClient.requestLEScan(
          {
            allowDuplicates: true,
            scanMode: ScanMode.SCAN_MODE_LOW_LATENCY,
          },
          (result) => {
            if (!result || !result.device || !result.device.deviceId) return;
            const id = result.device.deviceId;
            const name = result.localName || result.device.name || '';
            const prev = foundMap.get(id);
            const mergedName = name || (prev && prev.name) || '';
            const uuids = result.uuids || (prev && prev.uuids) || [];
            foundMap.set(id, {
              id,
              name: mergedName,
              rssi: typeof result.rssi === 'number' ? result.rssi : prev?.rssi,
              uuids,
              isSkyRc: isLikelySkyRcDevice(mergedName, uuids),
            });
            renderList();
          }
        );

        scanTimer = setTimeout(() => {
          stopScanSafe();
        }, 18000);
      } catch (err) {
        scanning = false;
        statusEl.textContent = t(`掃描失敗: ${err?.message || err}`, `Scan failed: ${err?.message || err}`);
      }
    }

    btnClose.addEventListener('click', cancelPicker);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) cancelPicker();
    });
    chkShowAll.addEventListener('change', () => {
      showAll = chkShowAll.checked;
      renderList();
    });
    btnRescan.addEventListener('click', () => {
      foundMap.clear();
      startScan();
    });

    await startScan();
  });
}

function installNativeBridge() {
  if (!Capacitor.isNativePlatform()) return;

  const bluetoothShim = {
    async getAvailability() {
      try {
        await ensureBleReady();
        return await BleClient.isEnabled();
      } catch (_) {
        return false;
      }
    },

    async requestDevice(_options) {
      return openNativeBlePickerModal();
    },

    async getDevices() {
      const known = loadKnownDevices();
      return known.map((d) => getOrCreateDevice(d.id, d.name));
    },
  };

  try {
    Object.defineProperty(navigator, 'bluetooth', {
      value: bluetoothShim,
      configurable: true,
      writable: true,
    });
  } catch (_) {
    navigator.bluetooth = bluetoothShim;
  }

  window.__nativeDownloadText = async function nativeDownloadText(content, filename, _mime) {
    try {
      const safeName = String(filename || 'skyrc_export.txt').replace(/[\\/:*?"<>|]/g, '_');
      const written = await Filesystem.writeFile({
        path: safeName,
        data: String(content ?? ''),
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      await Share.share({
        title: safeName,
        url: written.uri,
        dialogTitle: t(`匯出 ${safeName}`, `Export ${safeName}`),
      });
    } catch (err) {
      const msg = String(err?.message || err || '');
      if (/cancel/i.test(msg)) return;
      if (typeof window.showToast === 'function') {
        window.showToast(t(`匯出檔案失敗: ${msg}`, `Export failed: ${msg}`), 'error');
      }
    }
  };

  let keepAwakeActive = false;
  window.__nativeSyncKeepAwake = async function nativeSyncKeepAwake(shouldKeepAwake) {
    const next = !!shouldKeepAwake;
    if (next === keepAwakeActive) return;
    keepAwakeActive = next;
    try {
      if (next) {
        await KeepAwake.keepAwake();
      } else {
        await KeepAwake.allowSleep();
      }
    } catch (_) {}
  };

  StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
  StatusBar.setBackgroundColor({ color: '#0c1018' }).catch(() => {});

  App.addListener('backButton', () => {
    if (typeof activeScannerCloseFn === 'function') {
      activeScannerCloseFn();
      return;
    }
    const modal = document.getElementById('modalBackdrop');
    if (modal && modal.style.display && modal.style.display !== 'none' && typeof window.closeModal === 'function') {
      window.closeModal();
      return;
    }
    App.minimizeApp().catch(() => {});
  }).catch(() => {});
}

installNativeBridge();
