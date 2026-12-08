// ==UserScript==
// @name         AI Studio – APK herunterladen
// @namespace    https://aistudio.google.com/
// @version      1.2.0
// @description  Fügt in Google AI Studio neben „Install“ einen Button „APK“ hinzu, der die gebaute Android-App als .apk-Datei herunterlädt (statt per WebUSB zu installieren).
// @author       CatNoirBot
// @match        https://aistudio.google.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=aistudio.google.com
// @downloadURL  https://raw.githubusercontent.com/CatNoirBot/UserScripts/main/AIStudioApkDownload.user.js
// @updateURL    https://raw.githubusercontent.com/CatNoirBot/UserScripts/main/AIStudioApkDownload.user.js
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Konstanten (aus dem Netzwerk-Mitschnitt von AI Studio)
  // ---------------------------------------------------------------------------
  const RPC_HOST = 'https://alkalimakersuite-pa.clients6.google.com';
  const RPC_URL = RPC_HOST +
    '/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService/DownloadBuildArtifacts';
  // Kein API-Key im Script: Er wird zur Laufzeit aus den Anfragen der Seite
  // mitgeschnitten oder aus der Seitenkonfiguration (WIZ_global_data) gelesen.
  function pageApiKey() {
    if (captured.headers['x-goog-api-key']) return captured.headers['x-goog-api-key'];
    // Die Konfiguration enthält mehrere Keys; der für die AI-Studio-API steht
    // im Feld „WIu0Nc“. Nur wenn es das nicht gibt, den ersten Key nehmen.
    const PREFERRED = /"WIu0Nc"\s*:\s*"(AIza[0-9A-Za-z_-]{35})"/;
    const ANY = /"(AIza[0-9A-Za-z_-]{35})"/;
    try {
      const sources = [...document.querySelectorAll('script[type="application/json"]')]
        .map(el => el.textContent || '');
      if (window.WIZ_global_data) sources.push(JSON.stringify(window.WIZ_global_data));
      for (const re of [PREFERRED, ANY]) {
        for (const text of sources) {
          const m = text.match(re);
          if (m) return m[1];
        }
      }
    } catch (_) { /* egal */ }
    return null;
  }
  const BTN_ID = 'tm-apk-download-btn';
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const LOG = (...a) => console.log('[APK-Download]', ...a);

  // ---------------------------------------------------------------------------
  // 1) Header der Seite mitschneiden (API-Key, Auth, Ext-Header …)
  // ---------------------------------------------------------------------------
  const captured = { headers: {}, appId: null };
  const KEEP = [
    'authorization', 'x-goog-api-key', 'x-goog-authuser', 'x-user-agent',
    'x-aistudio-visit-id', 'content-type',
  ];

  function remember(url, headers, body) {
    if (!String(url).includes('alkalimakersuite-pa.clients6.google.com')) return;
    for (const [k, v] of Object.entries(headers || {})) {
      const key = k.toLowerCase();
      if (KEEP.includes(key) || key.startsWith('x-goog-ext-')) captured.headers[key] = v;
    }
    // App-ID aus GetApplet / DownloadBuildArtifacts merken
    if (/\/(GetApplet|DownloadBuildArtifacts)$/.test(String(url)) && typeof body === 'string') {
      const m = body.match(UUID_RE);
      if (m) captured.appId = m[0];
    }
  }

  const xOpen = XMLHttpRequest.prototype.open;
  const xSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const xSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__tmUrl = String(url);
    this.__tmHeaders = {};
    return xOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
    if (this.__tmHeaders) this.__tmHeaders[k] = v;
    return xSetHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    try { remember(this.__tmUrl, this.__tmHeaders, body); } catch (_) { /* egal */ }
    return xSend.apply(this, arguments);
  };

  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : input && input.url;
      const h = {};
      const src = (init && init.headers) || (input && input.headers);
      if (src) new Headers(src).forEach((v, k) => { h[k] = v; });
      remember(url, h, init && init.body);
    } catch (_) { /* egal */ }
    return origFetch(input, init);
  };

  // ---------------------------------------------------------------------------
  // 2) Auth-Header (SAPISIDHASH) frisch berechnen – wie AI Studio selbst
  // ---------------------------------------------------------------------------
  function getCookie(name) {
    for (const part of document.cookie.split(/;\s*/)) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
    }
    return null;
  }

  async function sha1Hex(text) {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function freshAuthorization() {
    const ts = Math.floor(Date.now() / 1000);
    const origin = location.origin;
    const pairs = [
      ['SAPISIDHASH', getCookie('SAPISID') || getCookie('__Secure-3PAPISID')],
      ['SAPISID1PHASH', getCookie('__Secure-1PAPISID')],
      ['SAPISID3PHASH', getCookie('__Secure-3PAPISID')],
    ];
    const out = [];
    for (const [label, sid] of pairs) {
      if (sid) out.push(`${label} ${ts}_${await sha1Hex(`${ts} ${sid} ${origin}`)}`);
    }
    return out.length ? out.join(' ') : null;
  }

  // ---------------------------------------------------------------------------
  // 3) Antwort auswerten: APK-Bytes (Base64 im JSON) finden
  // ---------------------------------------------------------------------------
  function b64ToBytes(s) {
    s = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(s);
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function isAab(bytes) {
    // AAB-Dateien enthalten „base/manifest/AndroidManifest.xml“, APKs nicht.
    const tail = bytes.subarray(Math.max(0, bytes.length - 4 * 1024 * 1024));
    return new TextDecoder('latin1').decode(tail).includes('base/manifest/AndroidManifest.xml');
  }

  function extractArtifacts(data) {
    const strings = [];
    (function walk(v, path) {
      if (typeof v === 'string') strings.push({ v, path });
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, path.concat(i)));
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], path.concat(k));
    })(data, []);

    const names = strings.filter(s => s.v.length < 300 && /\.(apk|aab|zip)$/i.test(s.v));
    const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

    // Die APK kommt in mehreren Base64-Stücken. Ab dem Stück mit ZIP-Header
    // („PK\x03\x04“ = Base64 „UEsDB…“) werden alle folgenden Base64-Strings
    // angehängt, bis das ZIP vollständig ist (End-of-Central-Directory passt).
    const files = [];
    let i = 0;
    while (i < strings.length) {
      const s = strings[i];
      if (s.v.length < 100 || !s.v.startsWith('UEsDB') || !B64.test(s.v)) { i++; continue; }
      const dec = new StreamDecoder();
      dec.push(s.v);
      let j = i + 1;
      while (!dec.complete() && j < strings.length && B64.test(strings[j].v)) {
        dec.push(strings[j].v);
        j++;
      }
      const bytes = dec.bytes();
      const named = names.length === 1 ? names[0] : names.find(n => samePrefix(n.path, s.path));
      files.push({
        bytes, parts: j - i, complete: dec.complete(),
        name: named ? named.v : null, aab: isAab(bytes),
      });
      i = j;
    }
    const urls = strings
      .filter(s => /^https:\/\//.test(s.v) && /\.(apk|aab)(\?|$)|storage\.googleapis\.com|googleusercontent\.com/i.test(s.v))
      .map(s => s.v);
    return { files, urls, strings };
  }

  function samePrefix(a, b) {
    // gleicher Eltern-Knoten oder Großeltern-Knoten
    const n = Math.min(a.length, b.length) - 2;
    return n >= 0 && a.slice(0, n + 1).every((x, k) => x === b[k]);
  }

  // Dekodiert Base64-Stücke nacheinander. Funktioniert sowohl, wenn jedes
  // Stück einzeln kodiert ist, als auch, wenn ein langer Base64-String an
  // beliebiger Stelle zerschnitten wurde (Rest wird ins nächste Stück übertragen).
  class StreamDecoder {
    constructor() { this.chunks = []; this.total = 0; this.carry = ''; }
    push(part) {
      let s = this.carry + part.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
      let cut = s.length - (s.length % 4);
      this.carry = s.slice(cut);
      s = s.slice(0, cut);
      if (!s) return;
      const b = b64ToBytes(s);
      this.chunks.push(b);
      this.total += b.length;
    }
    bytes() {
      const out = new Uint8Array(this.total);
      let off = 0;
      for (const c of this.chunks) { out.set(c, off); off += c.length; }
      return out;
    }
    complete() {
      if (this.carry.replace(/=+$/, '')) return false;
      // Nur das Ende (≤ 66 KB) prüfen: End-of-Central-Directory-Record muss stimmen
      const need = 22 + 65535;
      const tailChunks = [];
      let len = 0;
      for (let k = this.chunks.length - 1; k >= 0 && len < need; k--) {
        tailChunks.unshift(this.chunks[k]);
        len += this.chunks[k].length;
      }
      const tail = new Uint8Array(len);
      let off = 0;
      for (const c of tailChunks) { tail.set(c, off); off += c.length; }
      return zipComplete(tail, this.total - len, this.total);
    }
  }

  function zipComplete(tail, tailStart, total) {
    const n = tail.length;
    const min = Math.max(0, n - 22 - 65535);
    for (let p = n - 22; p >= min; p--) {
      if (tail[p] === 0x50 && tail[p + 1] === 0x4b && tail[p + 2] === 0x05 && tail[p + 3] === 0x06) {
        const dv = new DataView(tail.buffer, tail.byteOffset + p, 22);
        const cdSize = dv.getUint32(12, true);
        const cdOffset = dv.getUint32(16, true);
        const commentLen = dv.getUint16(20, true);
        const abs = tailStart + p;
        if (cdOffset + cdSize === abs && abs + 22 + commentLen === total) return true;
      }
    }
    return false;
  }

  function describe(strings) {
    // kurze Strukturübersicht für die Fehlersuche (ohne Dateninhalt)
    return strings.slice(0, 60).map(s =>
      `[${s.path.join(',')}] Länge ${s.v.length}: ${s.v.length > 40 ? s.v.slice(0, 12) + '…' : s.v}`
    ).join('\n');
  }

  // ---------------------------------------------------------------------------
  // 4) Download ausführen
  // ---------------------------------------------------------------------------
  function currentAppId() {
    const m = location.pathname.match(UUID_RE);
    return m ? m[0] : captured.appId;
  }

  function appTitle() {
    const t = (document.title || '').split(/\s[|–-]\s/)[0].trim();
    return (t || 'app').replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, '_').slice(0, 60) || 'app';
  }

  function saveBytes(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/vnd.android.package-archive' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function requestArtifacts(appId, auth, onProgress) {
    const headers = {
      'content-type': 'application/json+protobuf',
      'x-user-agent': 'grpc-web-javascript/0.1',
      'x-goog-api-key': pageApiKey(),
      'x-goog-authuser': '0',
      ...captured.headers,
    };
    if (!headers['x-goog-api-key']) {
      throw new Error('API-Key der Seite nicht gefunden. Bitte die Seite neu laden und kurz warten.');
    }
    if (auth) headers.authorization = auth;
    else delete headers.authorization;

    const res = await origFetch(RPC_URL, {
      method: 'POST',
      mode: 'cors',
      credentials: 'include',
      headers,
      body: JSON.stringify([appId, 1]),
    });
    if (!res.ok) {
      const err = new Error(`Server antwortet mit HTTP ${res.status}`);
      err.status = res.status;
      err.detail = (await res.text().catch(() => '')).slice(0, 500);
      throw err;
    }
    // mit Fortschrittsanzeige lesen
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      onProgress(received);
    }
    const text = await new Blob(chunks).text();
    return JSON.parse(text.replace(/^\)\]\}'\s*/, ''));
  }

  async function downloadApk(setLabel) {
    const appId = currentAppId();
    if (!appId) throw new Error('Keine App-ID in der URL gefunden.');

    const progress = n => setLabel(`${(n / 1048576).toFixed(1)} MB …`);
    let data;
    const fresh = await freshAuthorization().catch(() => null);
    try {
      data = await requestArtifacts(appId, fresh || captured.headers.authorization, progress);
    } catch (e) {
      // Fallback: den zuletzt von der Seite selbst benutzten Auth-Header nehmen
      const old = captured.headers.authorization;
      if ((e.status === 401 || e.status === 403) && old && old !== fresh) {
        LOG('Frischer Auth-Header abgelehnt, versuche mitgeschnittenen …');
        data = await requestArtifacts(appId, old, progress);
      } else {
        throw e;
      }
    }

    setLabel('Entpacke …');
    const { files: found, urls, strings } = extractArtifacts(data);
    LOG('Gefundene Artefakte:', found.map(f => ({
      name: f.name, size: f.bytes.length, parts: f.parts, complete: f.complete, aab: f.aab,
    })), urls);

    const files = found.filter(f => f.complete);
    if (!files.length) {
      if (!found.length && urls.length) { window.open(urls[0], '_blank'); return; }
      const summary = describe(strings);
      console.log('[APK-Download] Antwort-Struktur:\n' + summary, data);
      const err = new Error(found.length
        ? 'Die APK in der Antwort ist unvollständig – es wurde nichts gespeichert.'
        : 'In der Antwort wurde keine APK gefunden. Wurde die App schon einmal gebaut?');
      err.detail = 'Antwort-Struktur (bitte an Claude schicken):\n' + summary.slice(0, 1500);
      throw err;
    }

    const base = appTitle();
    const apks = files.filter(f => !f.aab);
    const list = apks.length ? apks : files;
    list.forEach((f, i) => {
      const ext = f.aab ? 'aab' : 'apk';
      const suffix = list.length > 1 ? `-${(f.name || String(i + 1)).replace(/\.(apk|aab|zip)$/i, '')}` : '';
      saveBytes(f.bytes, `${base}${suffix}.${ext}`);
    });
  }

  // ---------------------------------------------------------------------------
  // 5) Button neben „Install“ einfügen
  // ---------------------------------------------------------------------------
  function findInstallButton() {
    for (const icon of document.querySelectorAll('button .material-symbols-outlined')) {
      if (icon.textContent.trim() === 'mobile_arrow_down') return icon.closest('button');
    }
    return document.querySelector('button[mattooltip="Install to your device"]');
  }

  function buildButton(installBtn) {
    const btn = installBtn.cloneNode(true); // gleiche Optik wie „Install“
    btn.id = BTN_ID;
    for (const attr of ['jslog', 'mattooltip', 'aria-describedby', 'cdk-describedby-host', 'disabled']) {
      btn.removeAttribute(attr);
    }
    btn.classList.remove('mat-mdc-tooltip-trigger');
    btn.setAttribute('aria-label', 'APK herunterladen');
    btn.title = 'APK als Datei herunterladen';
    btn.style.marginLeft = '4px';

    const icon = btn.querySelector('.material-symbols-outlined');
    const spans = [...btn.querySelectorAll('span')].filter(s => s !== icon);
    const label = spans[spans.length - 1] || btn.appendChild(document.createElement('span'));
    if (icon) icon.textContent = 'download';
    label.textContent = 'APK';

    const setLabel = t => { label.textContent = t; };
    let busy = false;
    btn.addEventListener('click', async ev => {
      ev.preventDefault();
      ev.stopPropagation();
      if (busy) return;
      busy = true;
      btn.style.opacity = '0.7';
      setLabel('Lade …');
      try {
        await downloadApk(setLabel);
        setLabel('Fertig ✓');
      } catch (e) {
        console.error('[APK-Download]', e, e.detail || '');
        setLabel('Fehler');
        alert('APK-Download fehlgeschlagen:\n' + e.message + (e.detail ? '\n\n' + e.detail : ''));
      } finally {
        busy = false;
        btn.style.opacity = '';
        setTimeout(() => setLabel('APK'), 3000);
      }
    }, true);
    return btn;
  }

  function ensureButton() {
    const installBtn = findInstallButton();
    if (!installBtn) return;
    const existing = document.getElementById(BTN_ID);
    if (existing && existing.previousElementSibling === installBtn) return;
    if (existing) existing.remove();
    installBtn.insertAdjacentElement('afterend', buildButton(installBtn));
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; ensureButton(); });
  }

  function start() {
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    schedule();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
