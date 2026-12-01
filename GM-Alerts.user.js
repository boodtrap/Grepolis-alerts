// ==UserScript==
// @name         GM-Alerts
// @version      1.0
// @description  Farm Alert, Gold Alert en Culture Alert — monitoring van boerendorpen, marktdata en cultuur. Geen externe uploads of polling; scans alleen op gebruikersinitiatief; gold-waarden alleen na expliciete klik (requestOffer, nooit confirmOffer).
// @author       Zambia1972, Copyright (c) 2025
// @copyright    Copyright (c) 2025, Zambia1972
// @match        https://zz34.grepolis.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_info
// @grant        GM_openInTab
// @grant        GM_notification
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @grant        GM_listValues
// @connect      *.grepolis.com
// @privacy      Geen persoonsgegevens worden gedeeld met externe servers. Er worden geen externe resources geladen; resource-iconen gebruiken de sprite-afbeelding van Grepolis' eigen CDN (gpzz.innogamescdn.com), dezelfde server die de game-UI zelf gebruikt. Alle instellingen worden lokaal opgeslagen via GM_setValue/localStorage. Game-requests: scanhale van marktdata via GET (alleen bij handmatige scan of toggle); Gold Alert stuurt uitsluitend bij een expliciete gebruikersklik op een 💰-knop één requestOffer-POST (informatief, er wordt nooit verkocht — geen confirmOffer). Notificaties via GM_notification blijven lokaal.
// ==/UserScript==


    'use strict';

    console.log('[GM-Alerts] Script geladen, versie 1.0');

    // ============================================================
    // Grepolis Alerts — standalone compat-laag
    // Vervangt de GPM-core waar de alert-modules op bouwen.
    // Geen externe uploads, geen Discord, geen Supabase.
    // ============================================================

    // ---------- Storage (GM_ + localStorage mirror) ----------
    const storage = {
        _normalize: function(value) {
            if (value === 'true') return true;
            if (value === 'false') return false;
            if (typeof value === 'string' && (value.startsWith('{') || value.startsWith('['))) {
                try { return JSON.parse(value); } catch (e) {}
            }
            return value;
        },
        get: function(key, defaultValue = null) {
            try {
                if (typeof GM_getValue !== 'undefined') {
                    const value = GM_getValue(key, undefined);
                    if (value !== undefined && value !== null) return this._normalize(value);
                }
            } catch (e) {}
            try {
                const raw = localStorage.getItem('gm_' + key);
                if (raw !== null) {
                    let value = JSON.parse(raw);
                    if (typeof value === 'string') value = this._normalize(value);
                    return value;
                }
            } catch (e) {}
            return defaultValue;
        },
        set: function(key, value) {
            const storedVal = typeof value === 'object' && value !== null ? JSON.stringify(value) : value;
            try { if (typeof GM_setValue !== 'undefined') GM_setValue(key, storedVal); } catch (e) {}
            try { localStorage.setItem('gm_' + key, JSON.stringify(storedVal)); } catch (e) {}
        },
        delete: function(key) {
            try { if (typeof GM_deleteValue !== 'undefined') GM_deleteValue(key); } catch (e) {}
            try { localStorage.removeItem('gm_' + key); } catch (e) {}
        }
    };

    // ---------- Log ----------
    const log = function(module, message, type) {
        const prefix = '[GrepolisAlerts:' + module + ']';
        if (type === 'error') console.error(prefix, message);
        else if (type === 'warn') console.warn(prefix, message);
        else if (type === 'success') console.log(prefix, '\u2713', message);
        else console.log(prefix, message);
    };

    // ---------- API (game-requests: jQuery > gpAjax > GM_xmlhttpRequest) ----------
    const API = {
        getUW: function() { return typeof unsafeWindow !== 'undefined' ? unsafeWindow : window; },
        getTownId: function() {
            const uw = this.getUW();
            return (uw.Game && uw.Game.townId) || null;
        },
        getWorldId: function() {
            const uw = this.getUW();
            return (uw.Game && uw.Game.world_id) || GPM.worldId || null;
        },
        getCSRFToken: function() {
            const uw = this.getUW();
            return (uw.Game && (uw.Game.csrfToken || uw.Game.token || uw.Game.h_token)) || GPM.csrfToken || null;
        },
        isAdvisorActive: function(advisor) {
            const uw = this.getUW();
            if (!uw.Game || !uw.Game.premium_features) {
                if (!this._advLogged) { this._advLogged = true; console.log('[GM-Alerts] premium_features niet gevonden:', uw.Game ? Object.keys(uw.Game).filter(k => /prem|advisor/i.test(k)) : 'Game ontbreekt'); }
                return false;
            }
            const pf = uw.Game.premium_features;
            const expiry = pf[advisor];
            const now = (uw.Timestamp ? uw.Timestamp.now() : Date.now() / 1000);
            const active = typeof expiry === 'number' ? expiry >= now : expiry === true;
            if (!this._advLogged || !active) {
                this._advLogged = true;
                console.log('[GM-Alerts] Advisor-check', advisor, '→', active, '| premium_features:', JSON.stringify(pf), '| now:', now);
            }
            return active;
        },
        nlInit: function() {
            try {
                const loader = this.getUW().NotificationLoader;
                return loader && typeof loader.isGameInitialized === 'function' ? !!loader.isGameInitialized() : true;
            } catch (error) { return true; }
        },
        forwardNotifications: function(response) {
            try {
                const root = response && response.json && typeof response.json === 'object' ? response.json : response;
                if (!root || typeof root !== 'object' || !Array.isArray(root.notifications) || !root.notifications.length) return false;
                const loader = this.getUW().NotificationLoader;
                if (!loader || typeof loader.recvNotifyData !== 'function') return false;
                loader.recvNotifyData(root, 'gm_alerts');
                return true;
            } catch (error) { return false; }
        },

        getChain: Promise.resolve(),
        lastGetStartedAt: 0,
        getMinGapMs: 1000,

        get: function(controller, action, params, townId) {
            const task = this.getChain.then(async () => {
                const wait = this.lastGetStartedAt + this.getMinGapMs - Date.now();
                if (wait > 0) await new Promise(r => setTimeout(r, wait));
                this.lastGetStartedAt = Date.now();
                return this._getImmediate(controller, action, params || {}, townId);
            });
            this.getChain = task.catch(() => {});
            return task;
        },

        _getImmediate: function(controller, action, params, townId) {
            return new Promise((resolve, reject) => {
                const uw = this.getUW();
                const tid = townId || this.getTownId();
                const csrf = this.getCSRFToken();
                const queryData = { town_id: tid, action: action, h: csrf };
                Object.assign(queryData, params);
                const timeout = setTimeout(() => reject(new Error('API GET timeout: ' + controller + '/' + action + ' (30s)')), 30000);
                const $ = uw.jQuery || uw.$;
                if ($ && typeof $.ajax === 'function') {
                    this._getViaJQuery(uw, $, controller, action, queryData, timeout, resolve, reject);
                    return;
                }
                if (uw.gpAjax && typeof uw.gpAjax.ajaxGet === 'function') {
                    this._getViaGpAjax(uw, controller, action, queryData, timeout, resolve, reject);
                    return;
                }
                this._getViaXhr(controller, action, queryData, timeout, resolve, reject);
            });
        },

        _getViaJQuery: function(uw, $, controller, action, queryData, timeout, resolve, reject) {
            $.ajax({
                url: '/game/' + controller,
                type: 'GET',
                dataType: 'json',
                data: queryData,
                timeout: 30000,
                success: function(resp) {
                    clearTimeout(timeout);
                    API.forwardNotifications(resp);
                    if (resp && resp.json && resp.json.error) reject(new Error(controller + '/' + action + ': ' + resp.json.error));
                    else resolve(resp);
                },
                error: function(xhr, status, error) {
                    clearTimeout(timeout);
                    const ajaxError = error || status || 'Ajax GET request mislukt';
                    if (status === 'parsererror' && uw.gpAjax && typeof uw.gpAjax.ajaxGet === 'function') {
                        try {
                            uw.gpAjax.ajaxGet(controller, action, queryData, true, function(layout, response) {
                                clearTimeout(timeout);
                                const result = response !== undefined ? response : layout;
                                if (result && result.json && result.json.error) reject(new Error(controller + '/' + action + ': ' + result.json.error));
                                else if (result && typeof result === 'object') resolve(result);
                                else reject(new Error(controller + '/' + action + ': JSON-response ongeldig; jQuery gaf ' + ajaxError + '.'));
                            });
                        } catch (fallbackError) {
                            reject(new Error(controller + '/' + action + ': jQuery gaf ' + ajaxError + '; gpAjax-fallback mislukte: ' + fallbackError.message));
                        }
                        return;
                    }
                    const httpError = new Error(controller + '/' + action + ': ' + ajaxError);
                    httpError.status = xhr && xhr.status;
                    reject(httpError);
                }
            });
        },

        _getViaGpAjax: function(uw, controller, action, queryData, timeout, resolve, reject) {
            uw.gpAjax.ajaxGet(controller, action, queryData, true, function(layout, response) {
                clearTimeout(timeout);
                const res = response !== undefined ? response : layout;
                if (res && res.json && res.json.error) reject(new Error(res.json.error));
                else resolve(res);
            });
        },

        _getViaXhr: function(controller, action, queryData, timeout, resolve, reject) {
            const queryStr = Object.entries(queryData)
                .map(function(kv) { const k = kv[0], v = kv[1]; return encodeURIComponent(k) + '=' + encodeURIComponent(typeof v === 'object' ? JSON.stringify(v) : v); })
                .join('&');
            const fullUrl = window.location.origin + '/game/' + controller + '?' + queryStr;
            GM_xmlhttpRequest({
                method: 'GET',
                url: fullUrl,
                timeout: 30000,
                headers: { 'X-Requested-With': 'XMLHttpRequest' },
                onload: function(res) {
                    clearTimeout(timeout);
                    try {
                        const json = JSON.parse(res.responseText);
                        API.forwardNotifications(json);
                        resolve(json);
                    } catch (e) { resolve(res); }
                },
                onerror: function(err) { clearTimeout(timeout); reject(err); },
                ontimeout: function() { clearTimeout(timeout); reject(new Error('API GET timeout: ' + controller + '/' + action + ' (30s)')); }
            });
        },

        post: function(controller, action, payload, townId) {
            return this._postImmediate(controller, action, payload, townId);
        },

        _postImmediate: function(controller, action, payload, townId) {
            return new Promise((resolve, reject) => {
                const uw = this.getUW();
                const tid = townId || this.getTownId();
                const csrf = this.getCSRFToken();
                const $ = uw.jQuery || uw.$;
                if (!tid) { reject(new Error('POST afgebroken: er is geen town_id beschikbaar')); return; }
                if (!csrf) { reject(new Error('POST afgebroken: er is geen CSRF-token beschikbaar')); return; }
                if ($ && typeof $.ajax === 'function') {
                    const url = '/game/' + controller + '?town_id=' + encodeURIComponent(tid) + '&action=' + encodeURIComponent(action) + '&h=' + encodeURIComponent(csrf);
                    $.ajax({
                        url: url,
                        type: 'POST',
                        dataType: 'json',
                        data: { json: typeof payload === 'string' ? payload : JSON.stringify(payload) },
                        success: function(resp) {
                            API.forwardNotifications(resp);
                            if (resp && resp.json && resp.json.error) reject(new Error(resp.json.error));
                            else resolve(resp);
                        },
                        error: function(xhr, status, error) { reject(new Error(error || status || 'Ajax POST request mislukt')); }
                    });
                    return;
                }
                if (uw.gpAjax && typeof uw.gpAjax.ajaxPost === 'function') {
                    const postParams = Object.assign({}, payload);
                    if (!postParams.town_id) postParams.town_id = parseInt(tid, 10);
                    uw.gpAjax.ajaxPost(controller, action, postParams, true, {
                        success: function(layout, response) {
                            const result = response !== undefined ? response : layout;
                            if (result && result.json && result.json.error) reject(new Error(result.json.error));
                            else resolve(result);
                        },
                        error: function(layout, error) {
                            reject(new Error(typeof error === 'string' ? error : error && (error.error || error.message) || 'gpAjax error'));
                        }
                    });
                    return;
                }
                if (typeof GM_xmlhttpRequest !== 'function') { reject(new Error('POST afgebroken: GM_xmlhttpRequest is niet beschikbaar')); return; }
                const fullUrl = window.location.origin + '/game/' + controller + '?town_id=' + encodeURIComponent(tid) + '&action=' + encodeURIComponent(action) + '&h=' + encodeURIComponent(csrf);
                const jsonStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
                GM_xmlhttpRequest({
                    method: 'POST',
                    url: fullUrl,
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
                    data: 'json=' + encodeURIComponent(jsonStr),
                    onload: function(res) {
                        try {
                            const json = JSON.parse(res.responseText);
                            API.forwardNotifications(json);
                            if (json.json && json.json.error) reject(new Error(json.json.error));
                            else resolve(json);
                        } catch (e) { reject(new Error('POST-response kon niet als JSON worden gelezen: ' + e.message)); }
                    },
                    onerror: function(err) { reject(new Error(err && err.error || 'GM POST request mislukt')); },
                    ontimeout: function() { reject(new Error('GM POST request is verlopen')); }
                });
            });
        }
    };

    // ---------- Toast ----------
    const toast = function(message, type) {
        let stack = document.getElementById('gm-toast-stack');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'gm-toast-stack';
            document.body.appendChild(stack);
        }
        const el = document.createElement('div');
        el.className = 'gm-toast ' + (type || 'info');
        el.textContent = String(message);
        stack.appendChild(el);
        setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; setTimeout(() => el.remove(), 400); }, 4000);
    };

    // ---------- Notify (in-game + desktop + toast; GEEN Discord/externe uploads) ----------
    const notify = function(message, options) {
        options = options || {};
        const type = options.type || 'info';
        const title = options.title || 'Grepolis Alerts';
        log('Notify', message, type);
        try {
            const uw = API.getUW();
            if (uw && uw.HumanMessage) {
                if (type === 'error' && typeof uw.HumanMessage.error === 'function') uw.HumanMessage.error(message);
                else if (type === 'success' && typeof uw.HumanMessage.success === 'function') uw.HumanMessage.success(message);
                else if (type === 'warn' && typeof uw.HumanMessage.warning === 'function') uw.HumanMessage.warning(message);
            }
        } catch (e) {}
        if (options.desktop !== false && storage.get('notify_desktop', true) && typeof GM_notification === 'function') {
            try { GM_notification({ title: title, text: String(message), timeout: options.timeout || 6000 }); } catch (e) {}
        }
        toast(message, type);
    };

    // ---------- UI-panel met tabs ----------
    const UI = {
        panel: null,
        callbacks: {},
        activeTab: null,

        styles: `
            #gm-alerts-launcher {
                position: fixed; top: 1px; left: 480px; z-index: 9999;
                width: 34px; height: 34px; border-radius: 6px;
                background-color: #000;
                border: 1px solid #d4af37;
                color: #ffd700; font-size: 16px;
                cursor: pointer;
                box-shadow: 0 0 5px rgba(212,175,55,0.45), inset 0 0 4px rgba(212,175,55,0.25);
                display: flex; align-items: center; justify-content: center;
                transition: box-shadow 0.15s ease, border-color 0.15s ease;
            }
            #gm-alerts-launcher:hover {
                border-color: #ffd700;
                box-shadow: 0 0 10px rgba(255,215,0,0.7), inset 0 0 6px rgba(255,215,0,0.3);
            }
            #gm-alerts-panel {
                position: fixed; top: 50px; right: 8px; z-index: 100001;
                width: 360px; max-height: 82vh; display: none; flex-direction: column;
                background: rgba(20,20,28,0.97); color: #eee;
                border: 1px solid #e94560; border-radius: 8px;
                box-shadow: 0 6px 24px rgba(0,0,0,0.6);
                font-family: Arial, sans-serif; font-size: 12px;
            }
            #gm-alerts-panel.visible { display: flex; }
            #gm-alerts-header {
                display: flex; justify-content: space-between; align-items: center;
                padding: 8px 10px; background: rgba(233,69,96,0.15);
                border-bottom: 1px solid rgba(233,69,96,0.4); border-radius: 8px 8px 0 0;
                font-weight: 700; color: #ff6b81; cursor: move; user-select: none;
            }
            #gm-alerts-close { background: none; border: none; color: #ff6b81; font-size: 18px; cursor: pointer; }
            #gm-alerts-tabs { display: flex; gap: 4px; padding: 6px 8px 0; flex-wrap: wrap; }
            .gm-tab {
                background: rgba(255,255,255,0.08); border: 1px solid rgba(233,69,96,0.4);
                color: #ddd; padding: 5px 9px; border-radius: 4px; cursor: pointer;
                font-size: 11px; font-weight: 600; transition: all .2s; user-select: none;
            }
            .gm-tab:hover { background: rgba(233,69,96,0.25); color: #fff; }
            .gm-tab.active { background: #e94560; color: #fff; border-color: #ff6b81; }
            #gm-alerts-contents { flex: 1; overflow-y: auto; padding: 8px; }
            .gm-tab-content { display: none; }
            .gm-tab-content.active { display: block; }
            .gm-section { margin-bottom: 12px; padding: 10px 12px; background: rgba(255,255,255,0.04); border-radius: 6px; border: 1px solid rgba(255,255,255,0.08); }
            .gm-section-title { font-weight: bold; color: #ff6b81; margin-bottom: 8px; font-size: 12px; border-bottom: 1px solid rgba(233,69,96,0.3); padding-bottom: 4px; }
            .gm-toggle-btn {
                background: #2a2f3f; color: #ddd; border: 1px solid rgba(233,69,96,0.4);
                padding: 6px 10px; border-radius: 5px; cursor: pointer; font-size: 11px;
                font-weight: 600; line-height: 1.35; transition: all .2s; text-align: center;
                display: inline-flex; align-items: center; justify-content: center;
                width: calc(33.333% - 6px); min-width: 105px; min-height: 46px;
                box-sizing: border-box; margin: 2px; vertical-align: top;
            }
            .gm-toggle-btn:hover { background: rgba(233,69,96,0.25); color: #fff; }
            .gm-toggle-btn.active { background: #2e7d32; border-color: #66bb6a; color: #fff; }
            .gm-toggle-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
            .gm-toggle-grid .gm-toggle-btn { width: 100%; margin: 0; }
            .gm-button {
                background: linear-gradient(135deg, #e94560 0%, #d83a56 100%); color: #fff;
                border: 1px solid #ff6b81; padding: 6px 12px; border-radius: 5px;
                cursor: pointer; font-size: 11px; font-weight: 600; transition: all .2s;
                display: inline-flex; align-items: center; justify-content: center; gap: 5px;
            }
            .gm-button:hover { background: linear-gradient(135deg, #ff6b81 0%, #e94560 100%); box-shadow: 0 2px 10px rgba(233,69,96,0.4); }
            .gm-button-secondary { background: rgba(255,255,255,0.1); border: 1px solid rgba(255,255,255,0.2); color: #eee; }
            .gm-button-secondary:hover { background: rgba(255,255,255,0.2); color: #fff; }
            .gm-input, .gm-select {
                width: 100%; padding: 6px 8px; background: rgba(0,0,0,0.35);
                border: 1px solid rgba(233,69,96,0.5); border-radius: 4px; color: #fff;
                margin: 4px 0; box-sizing: border-box; font-size: 11px;
            }
            .gm-input:focus, .gm-select:focus { outline: none; border-color: #ff6b81; box-shadow: 0 0 5px rgba(233,69,96,0.5); }
            .gm-badge { padding: 3px 8px; border-radius: 4px; font-size: 10.5px; font-weight: bold; letter-spacing: .5px; display: inline-block; }
            .gm-badge-idle { background: #33394a; color: #aaa; border: 1px solid #4a5168; }
            .gm-badge-success { background: rgba(76,175,80,0.2); border: 1px solid #4caf50; color: #69f0ae; }
            .gm-badge-error { background: rgba(244,67,54,0.2); border: 1px solid #f44336; color: #ff5252; }
            .gm-badge-info { background: rgba(33,150,243,0.2); border: 1px solid #2196f3; color: #40c4ff; }
            .gm-status { padding: 6px 10px; margin: 6px 0; border-radius: 4px; font-size: 11px; }
            .gm-status.success { background: rgba(76,175,80,0.15); border: 1px solid #4caf50; color: #81c784; }
            .gm-status.error { background: rgba(244,67,54,0.15); border: 1px solid #f44336; color: #e57373; }
            .gm-status.info { background: rgba(33,150,243,0.15); border: 1px solid #2196f3; color: #64b5f6; }
            .gm-log-container { max-height: 140px; overflow-y: auto; font-family: Consolas, monospace; font-size: 10px; background: rgba(0,0,0,0.4); padding: 6px 8px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.08); }
            .gm-log-entry { margin-bottom: 2px; line-height: 1.35; word-break: break-word; }
            .gm-log-success { color: #81c784; } .gm-log-error { color: #e57373; } .gm-log-warn { color: #ffb74d; } .gm-log-info { color: #90caf9; }
            .gm-city-row { display: flex; justify-content: space-between; align-items: center; padding: 6px 8px; margin: 4px 0; background: rgba(255,255,255,0.04); border-radius: 4px; border-left: 3px solid #e94560; }
            .gm-city-row:hover { background: rgba(255,255,255,0.08); }
            .gm-kv { display: flex; justify-content: space-between; gap: 8px; margin: 4px 0; }
            .gm-muted { color: #aaa; font-size: 11px; }
            label.gm-muted { display: block; margin: 6px 0 2px; }
            textarea.gm-input { min-height: 90px; resize: vertical; font-family: Consolas, monospace; font-size: 11px; }
            #gm-toast-stack { position: fixed; bottom: 16px; right: 16px; z-index: 100000; display: flex; flex-direction: column; gap: 6px; pointer-events: none; }
            .gm-toast { pointer-events: auto; min-width: 220px; max-width: 320px; padding: 8px 12px; border-radius: 6px; color: #fff; font-size: 12px; background: #2a2f45; border-left: 4px solid #90caf9; box-shadow: 0 4px 16px rgba(0,0,0,0.4); transition: opacity .4s; }
            .gm-toast.success { border-left-color: #81c784; } .gm-toast.error { border-left-color: #e57373; } .gm-toast.warn { border-left-color: #ffb74d; }
            #gm-alarm-stack { position: fixed; left: 8px; bottom: 8px; z-index: 99996; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
            #gm-alarm-stack > #gm-farm-alarm, #gm-alarm-stack > #gm-culturealert-panel, #gm-alarm-stack > #gm-gold-alarm { position: static !important; top: auto !important; right: auto !important; bottom: auto !important; left: auto !important; }
            #gm-alarm-stack > #gm-farm-alarm { order: 1; } #gm-alarm-stack > #gm-culturealert-panel { order: 2; } #gm-alarm-stack > #gm-gold-alarm { order: 3; }
            #gm-alarm-stack > #gm-farm-alarm, #gm-alarm-stack > #gm-culturealert-panel { width: 310px !important; box-sizing: border-box; }
            #gm-alarm-stack > #gm-gold-alarm { width: 430px !important; box-sizing: border-box; }
            #gm-farm-alarm { display: none; padding: 7px 11px; background: rgba(22,24,36,0.94); border: 1px solid #e94560; border-radius: 5px; color: #fff; font-size: 11px; cursor: pointer; }
            #gm-farm-alarm.visible { display: block; } #gm-farm-alarm.ready { border-color: #4caf50; color: #a5d6a7; }
            .gm-alarm-header { font-weight: 700; }
            .gm-table { width: 100%; border-collapse: collapse; font-size: 11px; }
            .gm-table th { text-align: left; padding: 4px 6px; color: #ff6b81; border-bottom: 1px solid rgba(233,69,96,0.3); font-size: 10px; text-transform: uppercase; }
            .gm-table td { padding: 4px 6px; border-bottom: 1px solid rgba(255,255,255,0.06); }
            .gm-table tr:hover td { background: rgba(255,255,255,0.04); }
            .resources_small { font-size: 10px; color: #aaa; }
        `,

        ensurePanel: function() {
            if (this.panel) return this.panel;
            if (typeof GM_addStyle !== 'undefined') GM_addStyle(this.styles);
            else { const s = document.createElement('style'); s.textContent = this.styles; document.head.appendChild(s); }

            const launcher = document.createElement('button');
            launcher.id = 'gm-alerts-launcher';
            launcher.textContent = '\uD83D\uDD14';
            launcher.title = 'Grepolis Alerts';
            launcher.addEventListener('click', () => this.toggle());
            document.body.appendChild(launcher);

            this.panel = document.createElement('div');
            this.panel.id = 'gm-alerts-panel';
            this.panel.innerHTML =
                '<div id="gm-alerts-header"><span>\uD83D\uDD14 Grepolis Alerts</span><button id="gm-alerts-close" title="Sluiten">\u00D7</button></div>' +
                '<div id="gm-alerts-tabs"></div>' +
                '<div id="gm-alerts-contents"></div>';
            document.body.appendChild(this.panel);

            this.panel.querySelector('#gm-alerts-close').addEventListener('click', () => this.toggle());
            this.panel.querySelector('#gm-alerts-header').addEventListener('click', (e) => {
                if (e.target.id === 'gm-alerts-close') return;
                // Simpel draggable via header
                const header = e.currentTarget;
                const startX = e.clientX, startY = e.clientY;
                const rect = this.panel.getBoundingClientRect();
                const offX = startX - rect.left, offY = startY - rect.top;
                const move = (ev) => {
                    this.panel.style.left = (ev.clientX - offX) + 'px';
                    this.panel.style.top = (ev.clientY - offY) + 'px';
                    this.panel.style.right = 'auto';
                };
                const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
                document.addEventListener('mousemove', move);
                document.addEventListener('mouseup', up);
            });

            // Delegated handlers (zelfde contract als GM-core)
            this.panel.addEventListener('click', (e) => {
                const toggle = e.target.closest('.gm-toggle-switch, .gm-toggle-btn');
                if (toggle) {
                    const key = toggle.getAttribute('data-key') || (toggle.dataset && toggle.dataset.key);
                    const advisorMap = {
                        'farmalert_enabled': 'captain',
                        'goldalert_enabled': 'curator',
                        'culturealert_enabled': 'curator'
                    };
                    const requiredAdvisor = advisorMap[key];
                    if (requiredAdvisor && !API.isAdvisorActive(requiredAdvisor)) {
                        notify((requiredAdvisor === 'curator' ? 'Curator' : 'Kapitein') + ' (premium) vereist voor deze functie.', { type: 'warn' });
                        e.preventDefault(); e.stopPropagation();
                        return;
                    }
                    toggle.classList.toggle('active');
                    const isActive = toggle.classList.contains('active');
                    storage.set(key, isActive);
                    const cb = this.callbacks[toggle.id];
                    this.executeCallback(cb, isActive);
                    return;
                }
                const btn = e.target.closest('button.gm-button[data-btn-id]');
                if (btn) {
                    const btnId = btn.getAttribute('data-btn-id') || (btn.dataset && btn.dataset.btnId);
                    this.executeCallback(this.callbacks[btnId], e);
                    return;
                }
            });
            return this.panel;
        },

        toggle: function() {
            const p = this.ensurePanel();
            p.classList.toggle('visible');
        },

        executeCallback: function(callback, ...args) {
            if (typeof callback === 'function') {
                try { callback(...args); } catch (e) { log('UI', 'Fout in callback: ' + e.message, 'error'); }
            }
        },

        addTab: function(id, title, content) {
            const panel = this.ensurePanel();
            const tabsContainer = panel.querySelector('#gm-alerts-tabs');
            const contentsContainer = panel.querySelector('#gm-alerts-contents');
            if (document.getElementById('gm-tab-' + id)) {
                document.getElementById('gm-tab-' + id).innerHTML = content;
                return;
            }
            const tab = document.createElement('div');
            tab.className = 'gm-tab';
            tab.textContent = title;
            tab.setAttribute('data-tab', id);
            tab.addEventListener('click', () => this.switchTab(id));
            tabsContainer.appendChild(tab);

            const contentDiv = document.createElement('div');
            contentDiv.className = 'gm-tab-content';
            contentDiv.id = 'gm-tab-' + id;
            contentDiv.innerHTML = content;
            contentsContainer.appendChild(contentDiv);
            if (!this.activeTab) this.switchTab(id);
        },

        switchTab: function(id) {
            const panel = this.panel;
            if (!panel) return;
            this.activeTab = id;
            panel.querySelectorAll('.gm-tab').forEach(t => t.classList.toggle('active', t.getAttribute('data-tab') === id));
            panel.querySelectorAll('.gm-tab-content').forEach(c => c.classList.toggle('active', c.id === 'gm-tab-' + id));
        },

        setTabVisibility: function() {},

        createToggle: function(label, key, defaultValue, callback) {
            const currentValue = storage.get(key, defaultValue);
            const toggleId = 'gm-toggle-' + key.replace(/[^a-zA-Z0-9]/g, '_');
            if (callback) this.callbacks[toggleId] = callback;
            return '<button type="button" class="gm-toggle-btn ' + (currentValue ? 'active' : '') + '" id="' + toggleId + '" data-key="' + key + '" data-toggle-id="' + toggleId + '">' + label + '</button>';
        },

        createButton: function(label, onClick, className, extraStyle) {
            const buttonId = 'gm-btn-' + Math.random().toString(36).substr(2, 9);
            if (onClick) this.callbacks[buttonId] = onClick;
            return '<button class="gm-button ' + (className || '') + '" id="' + buttonId + '" data-btn-id="' + buttonId + '" style="' + (extraStyle || '') + '">' + label + '</button>';
        }
    };

    // ---------- GPM facade ----------
    const GPM = {
        version: '1.0',
        worldId: null,
        townId: null,
        csrfToken: null,
        MODULE_CATALOG: [
            { id: 'FarmAlert', key: 'module_farmalert', label: 'Farm Alert', defaultOn: true, tabId: 'farmalert' },
            { id: 'GoldAlert', key: 'module_goldalert', label: 'Gold Alert', defaultOn: true, tabId: 'goldalert' },
            { id: 'CultureAlert', key: 'module_culturealert', label: 'Culture Alert', defaultOn: true, tabId: 'culturealert' }
        ],
        storage: storage,
        log: function(module, message, type) { log(module, message, type); },
        notify: notify,
        isModuleEnabled: function(moduleId) {
            const entry = this.MODULE_CATALOG.find(m => m.id === moduleId);
            if (!entry) return true;
            const val = storage.get(entry.key, entry.defaultOn);
            return val !== false && val !== 'false' && val !== 0;
        },
        getAlarmStack: function() {
            let stack = document.getElementById('gm-alarm-stack');
            if (!stack) {
                stack = document.createElement('div');
                stack.id = 'gm-alarm-stack';
                document.body.appendChild(stack);
            }
            return stack;
        },
        popupFrame: function(innerHtml, tableStyle) {
            const ts = tableStyle || 'width:100%;border-spacing:0;';
            return '<table class="popup" cellspacing="0" cellpadding="0" style="' + ts + '"><tr class="popup_top"><td class="popup_top_left"></td><td class="popup_top_middle"></td><td class="popup_top_right"></td></tr><tr><td class="popup_middle_left">&nbsp;</td><td class="popup_middle_middle" style="width:auto;padding:8px 10px;color:#4a3413;font-size:11px;font-family:Arial,sans-serif;vertical-align:top;">' + innerHtml + '</td><td class="popup_middle_right">&nbsp;</td></tr><tr class="popup_bottom"><td class="popup_bottom_left"></td><td class="popup_bottom_middle"></td><td class="popup_bottom_right"></td></tr></table>';
        },
        bindHoverTip: function(el, text) {
            if (!el) return;
            el.removeAttribute('title');
            let tip = null, timer = null;
            const show = () => {
                timer = setTimeout(() => {
                    tip = document.createElement('div');
                    tip.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;max-width:80vw;';
                    tip.innerHTML = GPM.popupFrame('<div style="max-width:70ch;">' + (typeof text === 'function' ? text() : text) + '</div>', 'border-spacing:0;');
                    (document.getElementById('popup_div_curtain') || document.body).appendChild(tip);
                    const r = el.getBoundingClientRect();
                    const tw = tip.offsetWidth, th = tip.offsetHeight;
                    let top = r.bottom + 4;
                    if (top + th > window.innerHeight - 4) top = Math.max(4, r.top - th - 4);
                    let left = Math.min(Math.max(4, r.left), Math.max(4, window.innerWidth - tw - 4));
                    tip.style.left = left + 'px';
                    tip.style.top = top + 'px';
                }, 300);
            };
            const hide = () => { clearTimeout(timer); if (tip) { tip.remove(); tip = null; } };
            el.addEventListener('mouseenter', show);
            el.addEventListener('mouseleave', hide);
        },
        switchToTownViaList: function(townId) {
            try {
                const uw = API.getUW();
                if (uw && uw.HelperTown && typeof uw.HelperTown.townSwitch === 'function'
                        && typeof uw.TownRelationProvider === 'function'
                        && new uw.TownRelationProvider(townId).getModel()) {
                    uw.HelperTown.townSwitch(townId);
                    return true;
                }
            } catch (e) {}
            return false;
        }
    };

    const GPM_API = API;
    const GPM_UI = UI;

    // Alarm-klikken opent het alerts-paneel
    window.GrepoMain = { openGmPanel: function() { UI.toggle(); } };

    // ---------- Game-ready + module-queue ----------
    const pending = [];
    function GPM_whenReady(name, factory) { pending.push([name, factory]); }

    function flushModules() {
        console.log('[GM-Alerts] Game klaar, modules initialiseren (' + pending.length + ')');
        // Verwijder verouderde module-disable keys uit eerdere versies
        ['module_farmalert', 'module_goldalert', 'module_culturealert'].forEach(function(k) { try { storage.delete(k); } catch (e) {} });
        const uw = API.getUW();
        try {
            if (uw.Game) {
                GPM.worldId = uw.Game.world_id || null;
                GPM.townId = uw.Game.townId || null;
                GPM.csrfToken = (uw.Game.csrfToken || uw.Game.token || uw.Game.h_token) || null;
            }
        } catch (e) {}
        pending.splice(0).forEach(function(entry) {
            const name = entry[0], factory = entry[1];
            try {
                const mod = typeof factory === 'function' ? factory(GPM) : factory;
                if (mod) GPM['module_' + name] = mod;
            } catch (e) {
                log('Core', 'Module ' + name + ' kon niet laden: ' + e.message, 'error');
            }
        });
        log('Core', 'Grepolis Alerts geladen', 'success');
    }

    function waitForGame(callback, maxAttempts) {
        let attempts = 0;
        const limit = maxAttempts || 60;
        const timer = setInterval(() => {
            attempts++;
            const uw = API.getUW();
            const isGameReady = uw && uw.Game && (uw.Game.townId || uw.Game.player_id);
            if (isGameReady || attempts >= limit) {
                clearInterval(timer);
                if (!isGameReady) console.log('[GM-Alerts] Game niet gedetecteerd na ' + attempts + ' pogingen');
                callback();
            }
        }, 200);
    }

    waitForGame(flushModules);


// ============================================================
// ALERT-MODULES (Farm / Gold / Culture) — extrahiert uit Grepolis Manager
// ============================================================

    GPM_whenReady('FarmAlert', () => {
        const GPM_FarmAlert = {
            enabled: false,
            timer: null,
            scanning: false,
            scanIslands: null,
            islandCache: {},
            relationMapCache: new Map(),
            relationMapTimestamp: 0,
            lastAlarmReadyCount: 0,
            alarmAudioContext: null,
            alarmInterval: null,
            DEFAULT_INTERVAL_SECONDS: 120,

            init: function() {
                // Captain-check: FarmAlert alleen als Kapitein actief is
                if (!GPM_API.isAdvisorActive('captain')) {
                    GPM.log('FarmAlert', 'Kapitein niet actief — module uitgeschakeld', 'warn');
                    this.enabled = false;
                    GPM.storage.set('farmalert_enabled', false);
                    setTimeout(() => this.addUITab(), 600);
                    return;
                }
                this.enabled = GPM.storage.get('farmalert_enabled', false);
                this.islandCache = GPM.storage.get(this.scopedKey('farmalert_island_cache'), {});
                GPM.log('FarmAlert', 'Module initialized', 'success');
                setTimeout(() => {
                    this.addUITab();
                    if (GPM.isModuleEnabled('FarmAlert')) this.initAlarm();
                    this.updateAlarm();
                    if (this.enabled) { this.start(); setTimeout(() => { if (this.enabled && !this.scanning) this.scan(); }, 800); }
                }, 600);
            },

            scopedKey: function(name) {
                const uw = GPM_API.getUW();
                const world = GPM.worldId || (uw.Game && uw.Game.world_id) || 'unknown';
                const player = (uw.Game && uw.Game.player_id) || 0;
                return `${name}@${world}:${player}`;
            },

            addUITab: function() {
                if (document.getElementById('gm-tab-farmalert')) return;
                const interval = parseInt(GPM.storage.get('farmalert_interval', this.DEFAULT_INTERVAL_SECONDS), 10) || this.DEFAULT_INTERVAL_SECONDS;

                GPM_UI.addTab('farmalert', '🌾 Farm Alert', `
                    <div class="gm-section">
                        <div class="gm-section-title">🌾 Farm Alert Status</div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <span style="font-weight:600;">Status:</span>
                            <span id="farmalert-status-badge" class="gm-badge ${this.enabled ? 'gm-badge-success' : 'gm-badge-idle'}">
                                ${this.enabled ? 'ACTIEF' : 'INACTIEF'}
                            </span>
                        </div>
                        ${GPM_UI.createToggle('Farm Alert Inschakelen', 'farmalert_enabled', false, enabled => this.setEnabled(enabled))}
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; padding:6px 10px; background:rgba(0,0,0,0.25); border-radius:5px;">
                            <span>Volgende scan over:</span>
                            <span id="farmalert-countdown" style="font-size:16px; font-weight:bold; color:#ff6b81; font-family:monospace;">--:--</span>
                        </div>
                        <div style="margin-top:10px;">
                            ${GPM_UI.createButton('🔍 Nu scannen', () => this.scan(), 'gm-button', 'width:100%;')}
                        </div>
                    </div>
                    <div class="gm-section">
                        <div class="gm-section-title">⚙ Instellingen</div>
                        <label style="display:block; margin-bottom:2px; font-weight:600; font-size:11px;">Scan-interval (seconden):</label>
                        <input type="number" class="gm-input" id="farmalert-interval" value="${interval}" min="30" max="3600" step="10">
                        <div style="margin-top:8px;">
                            ${GPM_UI.createToggle('Alarmbalk bij klaarstaande dorpen', 'farmalert_alarm_enabled', GPM.storage.get('farmalert_alarm_enabled', true), enabled => this.setAlarmEnabled(enabled))}
                            ${GPM_UI.createToggle('Geluid bij nieuw klaar dorp', 'farmalert_alarm_sound', GPM.storage.get('farmalert_alarm_sound', false), enabled => this.setAlarmSound(enabled))}
                            ${GPM_UI.createToggle('Desktopmelding bij nieuw klaar dorp', 'farmalert_notify_desktop', GPM.storage.get('farmalert_notify_desktop', true))}
                        </div>
                        <div class="gm-muted">Scan is read-only: er worden geen acties in het spel uitgevoerd.</div>
                    </div>
                    <div class="gm-section">
                        <div class="gm-section-title">⭐ Boerendorp-overzicht</div>
                        <div id="farmalert-village-summary" class="gm-muted">Nog geen scan uitgevoerd.</div>
                        <div id="farmalert-village-levels" style="max-height: 180px; overflow-y: auto; margin-top:6px;"></div>
                    </div>
                    <div class="gm-section">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <div class="gm-section-title" style="margin:0;">📋 Activiteit Log</div>
                            ${GPM_UI.createButton('Wissen', () => this.clearLog(), 'gm-button gm-button-secondary', 'font-size:10px; padding:2px 6px;')}
                        </div>
                        <div id="farmalert-log" class="gm-log-container">
                            <div>Wachten op start...</div>
                        </div>
                    </div>
                `);

                setTimeout(() => {
                    const intervalInput = document.getElementById('farmalert-interval');
                    if (intervalInput) intervalInput.addEventListener('change', () => {
                        GPM.storage.set('farmalert_interval', Math.min(3600, Math.max(30, parseInt(intervalInput.value, 10) || this.DEFAULT_INTERVAL_SECONDS)));
                        if (this.enabled) this.scheduleNextScan();
                    });
                }, 100);
            },

            setEnabled: function(enabled) {
                this.enabled = !!enabled;
                GPM.storage.set('farmalert_enabled', this.enabled);
                const badge = document.getElementById('farmalert-status-badge');
                if (badge) {
                    badge.className = `gm-badge ${this.enabled ? 'gm-badge-success' : 'gm-badge-idle'}`;
                    badge.textContent = this.enabled ? 'ACTIEF' : 'INACTIEF';
                }
                if (this.enabled) { this.start(); setTimeout(() => { if (this.enabled && !this.scanning) this.scan(); }, 600); } else this.stop();
            },

            start: function() {
                if (this.timer || !GPM.isModuleEnabled('FarmAlert')) return;
                GPM.log('FarmAlert', 'Farm Alert started', 'success');
                this.initAlarm();
            },

            stop: function() {
                if (this.timer) { clearTimeout(this.timer); this.timer = null; }
                if (this.alarmInterval) { clearInterval(this.alarmInterval); this.alarmInterval = null; }
                const chip = document.getElementById('gm-farm-alarm');
                if (chip) chip.remove();
                this.updateCountdown();
                GPM.log('FarmAlert', 'Farm Alert stopped', 'info');
            },

            scheduleNextScan: function() {
                // Handmatig scannen: timer-gestuurde server-polling uitgeschakeld (security-regels)
                if (this.timer) { clearTimeout(this.timer); this.timer = null; }
                this.nextRunTime = null;
                this.updateCountdown();
            },

            updateCountdown: function() {
                const el = document.getElementById('farmalert-countdown');
                if (!el) return;
                if (!this.enabled || !this.nextRunTime) { el.textContent = '--:--'; return; }
                const diff = Math.max(0, Math.ceil((this.nextRunTime - Date.now()) / 1000));
                const m = Math.floor(diff / 60), s = diff % 60;
                el.textContent = `${m}:${String(s).padStart(2, '0')}`;
                if (diff <= 0) el.textContent = 'nu...';
            },

            scan: async function() {
                if (this.scanning) return;
                if (!GPM_API.isAdvisorActive('captain')) {
                    this.logActivity('Kapitein (premium) vereist voor Farm Alert.', 'warn');
                    GPM.log('FarmAlert', 'Scan geblokkeerd: captain niet actief', 'warn');
                    return;
                }
                this.scanning = true;
                try {
                    this.scanRequestCount = 0;
                    const towns = this.getAllTowns();
                    if (!towns.length) {
                        this.logActivity('Geen eigen steden gevonden.', 'warn');
                        return;
                    }
                    this.logActivity(`Scan gestart: ${towns.length} steden`, 'info');
                    this.scanIslands = {};
                    let totalVillages = 0;
                    for (const town of towns) {
                        const islandId = await this.getIslandId(town.id);
                        if (!islandId) continue;
                        const villages = await this.getFarmVillages(town.id, islandId);
                        totalVillages += villages.length;
                    }
                    this.scanIslands = null;
                    this.relationMapTimestamp = 0; // frissen voor ready-check
                    const state = this.getAlarmState();
                    this.logActivity(`Scan klaar: ${totalVillages} dorpen gevonden, ${state.ready} klaar`, state.ready ? 'success' : 'info');
                    this.renderVillageSummary();
                    if (state.ready > 0 && this.lastAlarmReadyCount === 0) {
                        const msg = `${state.ready} boerendorp${state.ready === 1 ? ' is' : 'en zijn'} klaar voor loot.`;
                        GPM.notify(msg, { type: 'success', title: 'Farm Alert' });
                        this.playAlarmSound();
                    }
                    this.lastAlarmReadyCount = state.ready;
                    this.updateAlarm();
                    GPM.storage.set(this.scopedKey('farmalert_island_cache'), this.islandCache);
                } catch (error) {
                    this.logActivity(`Scan mislukt: ${error.message}`, 'error');
                    GPM.log('FarmAlert', `Scan mislukt: ${error.message}`, 'error');
                } finally {
                    this.scanning = false;
                    this.scheduleNextScan();
                }
            },

            // ---------- Data ----------
            getAllTowns: function() {
                const uw = GPM_API.getUW();
                const towns = [];
                if (uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    Object.values(uw.ITowns.getTowns()).forEach(t => {
                        if (t && t.id) towns.push({ id: parseInt(t.id, 10), name: t.name || `Stad ${t.id}` });
                    });
                }
                if (towns.length === 0 && uw && uw.MM && typeof uw.MM.getModels === 'function') {
                    const townModels = uw.MM.getModels().Town;
                    if (townModels) Object.values(townModels).forEach(t => {
                        if (t && t.id) towns.push({ id: parseInt(t.id, 10), name: (t.get ? t.get('name') : t.attributes && t.attributes.name) || `Stad ${t.id}` });
                    });
                }
                if (towns.length === 0 && uw && uw.Game && uw.Game.townId) {
                    towns.push({ id: parseInt(uw.Game.townId, 10), name: uw.Game.town_name || `Stad ${uw.Game.townId}` });
                }
                return towns;
            },

            isRateLimitError: function(error) {
                return !!error && (Number(error.status) === 429 || /\b429\b|too many requests/i.test(String(error.message || '')));
            },

            getWithRetry: async function(controller, action, params, townId, label) {
                const maxAttempts = 3;
                for (let attempt = 1; ; attempt++) {
                    try {
                        return await GPM_API.get(controller, action, params, townId);
                    } catch (error) {
                        if (!this.isRateLimitError(error) || attempt >= maxAttempts) throw error;
                        const backoff = 5000 * Math.pow(2, attempt - 1);
                        const waitMs = Math.max(backoff, (Number(error.retryAfter) || 0) * 1000);
                        this.logActivity(`Rate limit (HTTP 429) bij ${label || controller}; wacht ${Math.round(waitMs / 1000)}s`, 'warn');
                        await new Promise(r => setTimeout(r, waitMs));
                    }
                }
            },

            sleep: function(ms) { return new Promise(resolve => setTimeout(resolve, ms)); },

            getIslandId: async function(townId) {
                if (this.islandCache[townId] && this.islandCache[townId].islandId) {
                    return this.islandCache[townId].islandId;
                }
                const uw = GPM_API.getUW();
                if (uw && uw.ITowns && typeof uw.ITowns.getTown === 'function') {
                    try {
                        const town = uw.ITowns.getTown(townId);
                        const raw = town && (town.island_id || (town.attributes && town.attributes.island_id) ||
                            (typeof town.get === 'function' && town.get('island_id')) ||
                            (typeof town.getIslandId === 'function' && town.getIslandId()));
                        const id = Number(raw);
                        if (Number.isInteger(id) && id > 0) return id;
                    } catch (error) { /* fallback */ }
                }
                try {
                    const townModels = uw && uw.MM && typeof uw.MM.getModels === 'function' ? uw.MM.getModels().Town : null;
                    const model = townModels && (townModels[townId] || townModels[String(townId)]);
                    if (model) {
                        const raw = typeof model.get === 'function' ? model.get('island_id') : model.attributes && model.attributes.island_id;
                        const id = Number(raw);
                        if (Number.isInteger(id) && id > 0) return id;
                    }
                } catch (error) { /* geen island_id in MM model */ }
                try {
                    const resp = await this.getWithRetry('town_info', 'info', {
                        id: townId,
                        json: JSON.stringify({ id: townId, town_id: townId })
                    }, townId, `town_info stad ${townId}`);
                    const htmlCandidates = [
                        resp && resp.plain && resp.plain.html,
                        resp && resp.json && resp.json.plain && resp.json.plain.html,
                        resp && resp.json && resp.json.json && resp.json.json.plain && resp.json.json.plain.html,
                        resp && resp.json && resp.json.html,
                        resp && resp.json && resp.json.json && resp.json.json.html,
                        typeof resp === 'string' ? resp : null
                    ];
                    for (const html of htmlCandidates) {
                        const islandId = this.parseIslandIdFromHtml(html);
                        if (islandId) return islandId;
                    }
                } catch (e) {
                    GPM.log('FarmAlert', `Eiland-ID voor stad ${townId} niet gevonden: ${e.message}`, 'warn');
                }
                return null;
            },

            parseIslandIdFromHtml: function(html) {
                if (typeof html !== 'string' || !html) return null;
                const validId = value => {
                    const id = Number(value);
                    return Number.isInteger(id) && id > 0 ? id : null;
                };
                const anchorPattern = /<a\b(?=[^>]*\bclass\s*=\s*["'][^"']*\bgp_island_link\b[^"']*["'])[^>]*>/gi;
                let anchorMatch;
                while ((anchorMatch = anchorPattern.exec(html))) {
                    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(anchorMatch[0]);
                    if (hrefMatch && hrefMatch[1].charAt(0) === '#') {
                        try {
                            const encoded = hrefMatch[1].slice(1).replace(/-/g, '+').replace(/_/g, '/');
                            const decoded = JSON.parse(atob(encoded + '='.repeat((4 - encoded.length % 4) % 4)));
                            const id = validId(decoded && decoded.id);
                            if (id) return id;
                        } catch (error) { /* decode failed */ }
                    }
                }
                const patterns = [
                    /["']?island_id["']?\s*[:=]\s*["']?(\d+)/i,
                    /data-island_id\s*=\s*["'](\d+)["']/i,
                    /\bgp_island_link\b[^>]*>\s*(\d+)\s*</i
                ];
                for (const pattern of patterns) {
                    const match = pattern.exec(html);
                    const id = match && validId(match[1]);
                    if (id) return id;
                }
                return null;
            },

            fetchIslandFarmTowns: async function(townId, islandId) {
                const resp = await this.getWithRetry('island_info', 'index', {
                    json: JSON.stringify({ island_id: parseInt(islandId, 10), town_id: parseInt(townId, 10) })
                }, townId, `island_info eiland ${islandId}`);
                let list = null;
                if (resp && resp.json && resp.json.json && resp.json.json.farm_town_list) list = resp.json.json.farm_town_list;
                else if (resp && resp.json && resp.json.farm_town_list) list = resp.json.farm_town_list;
                else if (resp && resp.farm_town_list) list = resp.farm_town_list;
                if (!Array.isArray(list)) throw new Error('Response bevat geen farm_town_list');
                return list.filter(ft => ft && this.isFarmVillageUnlocked(ft))
                    .map(ft => parseInt(ft.id, 10))
                    .filter(id => Number.isFinite(id) && id > 0);
            },

            getFarmVillages: async function(townId, islandId) {
                const islandKey = parseInt(islandId, 10);
                this.scanIslands = this.scanIslands || {};
                let pending = this.scanIslands[islandKey];
                if (!pending) {
                    pending = this.fetchIslandFarmTowns(townId, islandKey);
                    this.scanIslands[islandKey] = pending;
                    pending.catch(() => { if (this.scanIslands && this.scanIslands[islandKey] === pending) delete this.scanIslands[islandKey]; });
                }
                const villages = await pending;
                this.islandCache[townId] = { islandId: islandKey, farmTowns: villages.slice() };
                return villages;
            },

            isFarmVillageUnlocked: function(village) {
                if (!village || typeof village !== 'object') return false;
                if (village.unlocked === true || village.is_unlocked === true) return true;
                const relation = Number(village.rel ?? village.relation_status ?? village.relation);
                return Number.isFinite(relation) && relation >= 1;
            },

            getFarmTownRelationModel: function(farmTownId) {
                if (Date.now() - this.relationMapTimestamp > 1000) {
                    const nextMap = new Map();
                    try {
                        const uw = GPM_API.getUW();
                        const collections = uw && uw.MM && typeof uw.MM.getCollections === 'function' ? uw.MM.getCollections() : null;
                        const relations = collections && collections.FarmTownPlayerRelation;
                        const relationCollections = !relations ? [] : Array.isArray(relations) ? relations : relations.models ? [relations] : Object.values(relations);
                        const addModel = model => {
                            const id = model && typeof model.get === 'function' ? model.get('farm_town_id') : model && model.attributes && model.attributes.farm_town_id;
                            if (id !== undefined && id !== null) nextMap.set(String(id), model);
                        };
                        relationCollections.forEach(collection => {
                            if (collection && Array.isArray(collection.models)) collection.models.forEach(addModel);
                            else if (collection && (typeof collection.get === 'function' || collection.attributes)) addModel(collection);
                        });
                    } catch (error) {
                        GPM.log('FarmAlert', `Farmrelaties konden niet worden gelezen: ${error.message}`, 'warn');
                    }
                    this.relationMapCache = nextMap;
                    this.relationMapTimestamp = Date.now();
                }
                return this.relationMapCache.get(String(farmTownId)) || null;
            },

            getFarmTownLootableAt: function(farmTownId) {
                const model = this.getFarmTownRelationModel(farmTownId);
                if (model) {
                    const value = typeof model.get === 'function' ? model.get('lootable_at') : model.attributes && model.attributes.lootable_at;
                    const timestamp = Number(value);
                    if (Number.isFinite(timestamp) && timestamp > 0) return timestamp < 1000000000000 ? timestamp * 1000 : timestamp;
                }
                return 0;
            },

            getVillageLevel: function(farmTownId) {
                const model = this.getFarmTownRelationModel(farmTownId);
                if (!model) return null;
                const raw = typeof model.get === 'function' ? model.get('expansion_stage') : model.attributes && model.attributes.expansion_stage;
                const level = Number(raw);
                return Number.isInteger(level) && level >= 1 && level <= 6 ? level : null;
            },

            getOwnTownIdSet: function() {
                return new Set(this.getAllTowns().map(town => String(town.id)));
            },

            getVillageTownMap: function() {
                const own = this.getOwnTownIdSet();
                const map = new Map();
                Object.entries(this.islandCache).forEach(([townId, entry]) => {
                    if (!own.has(String(townId)) || !entry || !Array.isArray(entry.farmTowns)) return;
                    entry.farmTowns.forEach(id => { if (!map.has(String(id))) map.set(String(id), Number(townId)); });
                });
                return map;
            },

            // ---------- Alarm ----------
            getAlarmState: function() {
                const villageIds = new Set(this.getVillageTownMap().keys());
                let ready = 0, earliest = 0;
                villageIds.forEach(id => {
                    const readyAt = this.getFarmTownLootableAt(id);
                    if (!readyAt || readyAt <= Date.now()) ready++;
                    else if (!earliest || readyAt < earliest) earliest = readyAt;
                });
                return { total: villageIds.size, ready, earliest };
            },

            updateAlarm: function() {
                const alarm = document.getElementById('gm-farm-alarm');
                if (!alarm) return;
                const body = alarm.querySelector('#gm-farm-alarm-body') || alarm;
                const enabled = GPM.storage.get('farmalert_alarm_enabled', true);
                alarm.classList.toggle('visible', enabled);
                if (!enabled) { this.lastAlarmReadyCount = 0; return; }
                const { ready, earliest } = this.getAlarmState();
                alarm.classList.toggle('ready', ready > 0);
                if (ready > 0) {
                    body.textContent = `${ready} dorp${ready === 1 ? '' : 'en'} kan worden geclaimd`;
                    alarm.dataset.gmTip = `${ready} boerendorp${ready === 1 ? '' : 'en'} kan worden geclaimd`;
                } else if (earliest) {
                    const seconds = Math.ceil((earliest - Date.now()) / 1000);
                    body.textContent = `Klaar over ${Math.floor(seconds / 60)}m ${seconds % 60}s`;
                    alarm.dataset.gmTip = 'Vroegste volgende boerendorp-cooldown';
                } else {
                    body.textContent = 'Nog geen dorpen gescand — voer een scan uit';
                    alarm.dataset.gmTip = 'Voer een scan uit';
                }
            },

            initAlarm: function() {
                if (document.getElementById('gm-farm-alarm')) return;
                const alarm = document.createElement('div');
                alarm.id = 'gm-farm-alarm';
                alarm.className = 'gm-farm-alarm';
                alarm.style.padding = '0';
                alarm.innerHTML = '<div class="gm-alarm-header" style="padding:6px 10px;font-weight:700;color:#a5d6a7;border-bottom:1px solid #4caf50;cursor:pointer;">🌾 Farm Alert</div><div id="gm-farm-alarm-body" style="padding:6px 10px;"></div>';
                alarm.addEventListener('click', e => {
                    if (e.target.closest('.gm-alarm-header')) return;
                    const main = window.GrepoMain;
                    if (main && typeof main.openGmPanel === 'function') main.openGmPanel();
                });
                const header = alarm.querySelector('.gm-alarm-header');
                if (header) header.addEventListener('click', () => this.openFarmOverview());
                GPM.bindHoverTip(alarm, () => alarm.dataset.gmTip || 'Klik op de kop voor Farming Town Overview of op het paneel voor GM-paneel');
                GPM.getAlarmStack().appendChild(alarm);
                if (this.alarmInterval) clearInterval(this.alarmInterval);
                this.alarmInterval = setInterval(() => { this.updateAlarm(); this.updateCountdown(); }, 1000);
            },

            setAlarmEnabled: function(enabled) { this.updateAlarm(); },
            setAlarmSound: function(enabled) {},

            openFarmOverview: function() {
                try {
                    const uw = GPM_API.getUW();
                    const factory = uw && uw.FarmTownOverviewWindowFactory;
                    if (factory && typeof factory.openFarmTownOverview === 'function') {
                        factory.openFarmTownOverview();
                    } else {
                        GPM.log('FarmAlert', 'FarmTownOverviewWindowFactory niet beschikbaar', 'warn');
                    }
                } catch (e) {
                    GPM.log('FarmAlert', `Farming Town Overview openen mislukt: ${e.message}`, 'warn');
                }
            },

            playAlarmSound: function() {
                if (!GPM.storage.get('farmalert_alarm_sound', false)) return;
                try {
                    if (!this.alarmAudioContext) this.alarmAudioContext = new (window.AudioContext || window.webkitAudioContext)();
                    if (this.alarmAudioContext.state === 'suspended') this.alarmAudioContext.resume();
                    const ctx = this.alarmAudioContext;
                    [0, 0.25].forEach(offset => {
                        const osc = ctx.createOscillator();
                        const gain = ctx.createGain();
                        osc.connect(gain); gain.connect(ctx.destination);
                        osc.frequency.value = 880;
                        osc.type = 'sine';
                        gain.gain.setValueAtTime(0.15, ctx.currentTime + offset);
                        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.3);
                        osc.start(ctx.currentTime + offset);
                        osc.stop(ctx.currentTime + offset + 0.3);
                    });
                } catch (e) { /* audio niet beschikbaar */ }
            },

            // ---------- UI ----------
            renderVillageSummary: function() {
                const summaryEl = document.getElementById('farmalert-village-summary');
                const container = document.getElementById('farmalert-village-levels');
                if (!summaryEl || !container) return;
                const villageMap = this.getVillageTownMap();
                const villages = [...villageMap.keys()].filter(id => /^\d+$/.test(id));
                if (!villages.length) {
                    summaryEl.textContent = 'Geen dorpen bekend. Voer een scan uit.';
                    container.innerHTML = '';
                    return;
                }
                const state = this.getAlarmState();
                summaryEl.textContent = `${villages.length} dorpen gevonden · ${state.ready} klaar · ${villages.length - state.ready} op cooldown`;
                const counts = {};
                const readyIds = [];
                villages.forEach(id => {
                    const readyAt = this.getFarmTownLootableAt(id);
                    const isReady = !readyAt || readyAt <= Date.now();
                    if (isReady) readyIds.push(id);
                    const level = this.getVillageLevel(id);
                    const key = level === null ? '?' : `Lv${level}`;
                    counts[key] = (counts[key] || 0) + 1;
                });
                container.innerHTML = `<div class="gm-muted" style="margin-bottom:4px;">Levels: ${Object.entries(counts).map(([k, v]) => `${v}× ${k}`).join(', ')}</div>` +
                    (readyIds.length
                        ? `<div style="color:#81c784;">Klaar (${readyIds.length}): ${readyIds.slice(0, 30).join(', ')}${readyIds.length > 30 ? '…' : ''}</div>`
                        : '<div class="gm-muted">Geen dorpen momenteel klaar.</div>');
            },

            logActivity: function(message, type = 'info') {
                const logEl = document.getElementById('farmalert-log');
                if (logEl) {
                    const timestamp = new Date().toLocaleTimeString();
                    const div = document.createElement('div');
                    div.className = `gm-log-entry gm-log-${type}`;
                    div.textContent = `[${timestamp}] ${message}`;
                    logEl.appendChild(div);
                    while (logEl.children.length > 100) logEl.removeChild(logEl.firstChild);
                    logEl.scrollTop = logEl.scrollHeight;
                }
                GPM.log('FarmAlert', message, type);
            },

            clearLog: function() {
                const logEl = document.getElementById('farmalert-log');
                if (logEl) logEl.innerHTML = '<div>Log gewist.</div>';
            },

            onEnable: function() { this.addUITab(); },
            onDisable: function() { this.stop(); }
        };

        GPM_FarmAlert.gameOnly = true;



        if (typeof GPM_FarmAlert.init === 'function') {
            try { GPM_FarmAlert.init(); GPM_FarmAlert.initialized = true; }
            catch (e) { console.error('[FarmAlert] Init failed:', e); }
        }

        console.log('[FarmAlert] Module loaded');
        return GPM_FarmAlert;
    });

    const RESOURCES = [
        { key: 'wood', label: 'Hout', icon: '🪵', sprite: '0 -671px' },
        { key: 'stone', label: 'Steen', icon: '🪨', sprite: '-698px -647px' },
        { key: 'iron', label: 'Zilver', icon: '⚙️', sprite: '-648px -647px' }
    ];

    GPM_whenReady('GoldAlert', () => {
        const GPM_GoldAlert = {
            enabled: false,
            timer: null,
            countdownTimer: null,
            scanning: false,
            lastAlertSignature: '',
            lastAlertRows: [],
            DEFAULT_INTERVAL_SECONDS: 60,

            init: function() {
                if (!GPM_API.isAdvisorActive('curator')) {
                    GPM.log('GoldAlert', 'Curator niet actief — module uitgeschakeld', 'warn');
                    this.enabled = false;
                    GPM.storage.set('goldalert_enabled', false);
                    setTimeout(() => { this.addUITab(); this.initGoldAlarm(); this.updateGoldAlarm(); }, 600);
                    return;
                }
                this.enabled = GPM.storage.get('goldalert_enabled', false);
                GPM.log('GoldAlert', 'Module initialized', 'success');
                setTimeout(() => {
                    this.addUITab();
                    this.initGoldAlarm();
                    this.updateGoldAlarm();
                    if (this.enabled) { this.ensureCountdownTimer(); this.start(); setTimeout(() => { if (this.enabled && !this.scanning) this.scan(); }, 800); }
                }, 600);
            },

            addUITab: function() {
                if (document.getElementById('gm-tab-goldalert')) return;
                const interval = parseInt(GPM.storage.get('goldalert_interval', this.DEFAULT_INTERVAL_SECONDS), 10) || this.DEFAULT_INTERVAL_SECONDS;
                const thr = r => GPM.storage.get(`goldalert_threshold_${r}`, 10000);
                const minCap = GPM.storage.get('goldalert_min_capacity', 1);

                GPM_UI.addTab('goldalert', '💰 Gold Alert', `
                    <div class="gm-section">
                        <div class="gm-section-title">💰 Gold Alert Status</div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <span style="font-weight:600;">Status:</span>
                            <span id="goldalert-status-badge" class="gm-badge ${this.enabled ? 'gm-badge-success' : 'gm-badge-idle'}">
                                ${this.enabled ? 'ACTIEF' : 'INACTIEF'}
                            </span>
                        </div>
                        ${GPM_UI.createToggle('Gold Alert Inschakelen', 'goldalert_enabled', false, enabled => this.setEnabled(enabled))}
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; padding:6px 10px; background:rgba(0,0,0,0.25); border-radius:5px;">
                            <span>Volgende scan over:</span>
                            <span id="goldalert-countdown" style="font-size:16px; font-weight:bold; color:#ffb74d; font-family:monospace;">--:--</span>
                        </div>
                        <div style="margin-top:10px;">
                            ${GPM_UI.createButton('🔍 Nu scannen', () => this.scan(), 'gm-button', 'width:100%;')}
                        </div>
                    </div>
                    <div class="gm-section">
                        <div class="gm-section-title">⚙ Alert-drempels</div>
                        <label style="display:block; margin-bottom:2px; font-weight:600; font-size:11px;">Scan-interval (seconden):</label>
                        <input type="number" class="gm-input" id="goldalert-interval" value="${interval}" min="15" max="3600" step="5">
                        ${RESOURCES.map(r => `
                            <label style="display:block; margin:6px 0 2px; font-weight:600; font-size:11px;">${r.icon} Min. ${r.label} voor alert:</label>
                            <input type="number" class="gm-input" id="goldalert-threshold-${r.key}" value="${thr(r.key)}" min="0" step="1000">
                        `).join('')}
                        <label style="display:block; margin:6px 0 2px; font-weight:600; font-size:11px;">Min. vrije transportcapaciteit:</label>
                        <input type="number" class="gm-input" id="goldalert-min-capacity" value="${minCap}" min="0" step="100">
                        <div style="margin-top:8px;">
                            ${GPM_UI.createToggle('Desktopmelding bij nieuwe alert', 'goldalert_notify_desktop', GPM.storage.get('goldalert_notify_desktop', true))}
                        </div>
                        <div class="gm-muted">Toont marktvraag en actuele goudoffertes. Er wordt nooit automatisch verkocht.</div>
                    </div>
                    <div class="gm-section">
                        <div class="gm-section-title">📊 Stad-overzicht</div>
                        <div id="goldalert-summary" class="gm-muted">Nog geen scan uitgevoerd.</div>
                        <div id="goldalert-table" style="max-height: 220px; overflow-y: auto; margin-top:6px;"></div>
                    </div>
                    <div class="gm-section">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <div class="gm-section-title" style="margin:0;">📋 Activiteit Log</div>
                            ${GPM_UI.createButton('Wissen', () => this.clearLog(), 'gm-button gm-button-secondary', 'font-size:10px; padding:2px 6px;')}
                        </div>
                        <div id="goldalert-log" class="gm-log-container">
                            <div>Wachten op start...</div>
                        </div>
                    </div>
                `);

                setTimeout(() => {
                    const bind = (id, fn) => {
                        const el = document.getElementById(id);
                        if (el) el.addEventListener('change', fn);
                    };
                    bind('goldalert-interval', e => {
                        GPM.storage.set('goldalert_interval', Math.min(3600, Math.max(15, parseInt(e.target.value, 10) || this.DEFAULT_INTERVAL_SECONDS)));
                        if (this.enabled) this.scheduleNextScan();
                    });
                    RESOURCES.forEach(r => bind(`goldalert-threshold-${r.key}`, e => {
                        GPM.storage.set(`goldalert_threshold_${r.key}`, Math.max(0, parseInt(e.target.value, 10) || 0));
                    }));
                    bind('goldalert-min-capacity', e => {
                        GPM.storage.set('goldalert_min_capacity', Math.max(0, parseInt(e.target.value, 10) || 0));
                    });
                }, 100);
            },

            setEnabled: function(enabled) {
                this.enabled = !!enabled;
                GPM.storage.set('goldalert_enabled', this.enabled);
                this.updateGoldAlarm();
                const badge = document.getElementById('goldalert-status-badge');
                if (badge) {
                    badge.className = `gm-badge ${this.enabled ? 'gm-badge-success' : 'gm-badge-idle'}`;
                    badge.textContent = this.enabled ? 'ACTIEF' : 'INACTIEF';
                }
                if (this.enabled) { this.start(); setTimeout(() => { if (this.enabled && !this.scanning) this.scan(); }, 600); } else this.stop();
            },

            start: function() {
                if (this.timer || !GPM.isModuleEnabled('GoldAlert')) return;
                GPM.log('GoldAlert', 'Gold Alert started', 'success');
                this.ensureCountdownTimer();
            },

            ensureCountdownTimer: function() {
                if (this.countdownTimer) return;
                this.countdownTimer = setInterval(() => this.updateCountdown(), 1000);
            },

            stop: function() {
                if (this.timer) { clearTimeout(this.timer); this.timer = null; }
                if (this.countdownTimer) { clearInterval(this.countdownTimer); this.countdownTimer = null; }
                this.updateCountdown();
                GPM.log('GoldAlert', 'Gold Alert stopped', 'info');
            },

            scheduleNextScan: function() {
                // Handmatig scannen: timer-gestuurde server-polling uitgeschakeld (security-regels)
                if (this.timer) { clearTimeout(this.timer); this.timer = null; }
                this.nextRunTime = null;
                this.updateCountdown();
            },

            updateCountdown: function() {
                const el = document.getElementById('goldalert-countdown');
                if (!el) return;
                if (!this.enabled || !this.nextRunTime) { el.textContent = '--:--'; return; }
                const diff = Math.max(0, Math.ceil((this.nextRunTime - Date.now()) / 1000));
                const m = Math.floor(diff / 60), s = diff % 60;
                el.textContent = `${m}:${String(s).padStart(2, '0')}`;
            },

            // ---------- Data (alleen lezen, geen API-calls) ----------
            getAllTowns: function() {
                const uw = GPM_API.getUW();
                const towns = [];
                if (uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    Object.values(uw.ITowns.getTowns()).forEach(t => {
                        if (t && t.id) towns.push({ id: parseInt(t.id, 10), name: t.name || `Stad ${t.id}` });
                    });
                }
                if (towns.length === 0 && uw && uw.MM && typeof uw.MM.getModels === 'function') {
                    const townModels = uw.MM.getModels().Town;
                    if (townModels) Object.values(townModels).forEach(t => {
                        if (t && t.id) towns.push({ id: parseInt(t.id, 10), name: (t.get ? t.get('name') : t.attributes && t.attributes.name) || `Stad ${t.id}` });
                    });
                }
                if (towns.length === 0 && uw && uw.Game && uw.Game.townId) {
                    towns.push({ id: parseInt(uw.Game.townId, 10), name: uw.Game.town_name || `Stad ${uw.Game.townId}` });
                }
                return towns;
            },

            getTownResources: function(townId) {
                const uw = GPM_API.getUW();
                let town = null;
                if (uw && uw.ITowns && typeof uw.ITowns.getTown === 'function') {
                    try { town = uw.ITowns.getTown(townId); } catch (e) { town = null; }
                }
                if (!town && uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    const collection = uw.ITowns.getTowns() || {};
                    town = collection[townId] || collection[String(townId)] || null;
                }
                if (!town && uw && uw.MM && typeof uw.MM.getModels === 'function') {
                    const models = uw.MM.getModels().Town || {};
                    town = models[townId] || models[String(townId)] || null;
                }
                let resources = null;
                if (town && typeof town.getCurrentResources === 'function') {
                    try { resources = town.getCurrentResources(); } catch (e) { resources = null; }
                }
                if ((!resources || typeof resources !== 'object') && town && typeof town.resources === 'function') {
                    try { resources = town.resources(); } catch (e) { resources = null; }
                }
                if (!resources || typeof resources !== 'object') resources = town && town.attributes && town.attributes.resources;
                if (!resources || typeof resources !== 'object') {
                    const a = town && town.attributes;
                    if (a && (a.wood !== undefined || a.stone !== undefined || a.iron !== undefined)) {
                        resources = { wood: a.wood, stone: a.stone, iron: a.iron };
                    }
                }
                if (!resources || typeof resources !== 'object') return null;
                const out = {};
                RESOURCES.forEach(r => {
                    const amount = Number(resources[r.key] !== undefined ? resources[r.key] : resources[r.key + '_amount']);
                    out[r.key] = Number.isFinite(amount) && amount >= 0 ? Math.floor(amount) : 0;
                });
                return out;
            },

            getFreeTradeCapacity: function(townId) {
                const uw = GPM_API.getUW();
                let town = null;
                if (uw && uw.ITowns && typeof uw.ITowns.getTown === 'function') {
                    try { town = uw.ITowns.getTown(townId); } catch (e) { town = null; }
                }
                if (!town && uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    const collection = uw.ITowns.getTowns() || {};
                    town = collection[townId] || collection[String(townId)] || null;
                }
                if (town && typeof town.getAvailableTradeCapacity === 'function') {
                    const capacity = Number(town.getAvailableTradeCapacity());
                    return Number.isFinite(capacity) && capacity >= 0 ? Math.floor(capacity) : null;
                }
                const attributes = town && town.attributes;
                const capacity = attributes && Number(attributes.available_trade_capacity);
                return Number.isFinite(capacity) && capacity >= 0 ? Math.floor(capacity) : null;
            },

            getMarketData: async function(townId) {
                const payload = {
                    model_url: 'PremiumExchange',
                    action_name: 'read',
                    town_id: parseInt(townId, 10),
                    nl_init: GPM_API.nlInit()
                };
                const response = await GPM_API.get('frontend_bridge', 'execute', { json: JSON.stringify(payload) }, townId);
                const data = response && response.json ? response.json : response;
                if (data && data.error) throw new Error(data.error);
                if (!data || typeof data !== 'object') return null;
                const out = {};
                RESOURCES.forEach(r => {
                    const market = data[r.key];
                    if (market && Number.isFinite(Number(market.capacity)) && Number.isFinite(Number(market.stock))) {
                        out[r.key] = {
                            capacity: Number(market.capacity),
                            stock: Number(market.stock),
                            demand: Math.max(0, Number(market.capacity) - Number(market.stock))
                        };
                    }
                });
                return out;
            },

            getResponseData: function(response) {
                return response && response.json ? response.json : response;
            },

            // Alleen een-offerte opvragen (geen confirmOffer => er wordt nooit verkocht)
            requestGoldOffer: async function(townId, resource, amount) {
                if (!GPM_API.isAdvisorActive || !GPM_API.isAdvisorActive('curator')) return null;
                const postPayload = {
                    model_url: 'PremiumExchange',
                    action_name: 'requestOffer',
                    arguments: {
                        type: 'sell',
                        gold: 100,
                        [resource]: Math.floor(amount),
                        town_id: parseInt(townId, 10)
                    }
                };
                const response = await GPM_API.post('frontend_bridge', 'execute', postPayload, townId, 'GoldAlert');
                const data = this.getResponseData(response);
                if (data && data.error) return null;
                const offer = data && data.offer;
                if (!offer) return null;
                const gold = Number(offer.gold);
                const offerAmount = Number(offer.resource_amount);
                if (!Number.isFinite(gold) || gold <= 0 || !Number.isFinite(offerAmount) || offerAmount <= 0) return null;
                return { gold: Math.floor(gold), amount: Math.floor(offerAmount) };
            },

            getTownGold: function(townId) {
                const uw = GPM_API.getUW();
                let town = null;
                if (uw && uw.ITowns && typeof uw.ITowns.getTown === 'function') {
                    try { town = uw.ITowns.getTown(townId); } catch (e) { town = null; }
                }
                if (!town && uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    const collection = uw.ITowns.getTowns() || {};
                    town = collection[townId] || collection[String(townId)] || null;
                }
                if (!town) return null;
                if (typeof town.getGold === 'function') {
                    const gold = Number(town.getGold());
                    if (Number.isFinite(gold)) return Math.floor(gold);
                }
                const candidates = [
                    town.attributes && town.attributes.gold,
                    typeof town.resources === 'function' ? town.resources().gold : null,
                    town.gold
                ];
                for (const value of candidates) {
                    const gold = Number(value);
                    if (Number.isFinite(gold) && gold >= 0) return Math.floor(gold);
                }
                return null;
            },

            scan: async function() {
                if (this.scanning) return;
                if (!GPM_API.isAdvisorActive('curator')) {
                    this.logActivity('Curator (premium) vereist voor Gold Alert.', 'warn');
                    GPM.log('GoldAlert', 'Scan geblokkeerd: curator niet actief', 'warn');
                    return;
                }
                this.scanning = true;
                try {
                    const towns = this.getAllTowns();
                    if (!towns.length) {
                        this.logActivity('Geen eigen steden gevonden.', 'warn');
                        return;
                    }
                    const minCapacity = Math.max(0, parseInt(GPM.storage.get('goldalert_min_capacity', 1), 10) || 0);
                    const rows = [];
                    const alerts = [];
                    const doneRows = [];
                    this.logActivity(`Scan gestart: ${towns.length} steden`, 'info');
                    let townIndex = 0;
                    const refreshProgress = () => {
                        this.lastAlertRows = doneRows
                            .filter(row => RESOURCES.some(r => row.sellable && row.sellable[r.key] > 0))
                            .sort((a, b) => this.rowTotalSellable(b) - this.rowTotalSellable(a));
                        this.updateGoldAlarm();
                        this.renderTable(rows);
                    };
                    for (const town of towns) {
                        townIndex++;
                        let resources = this.getTownResources(town.id);
                        const capacity = this.getFreeTradeCapacity(town.id);
                        if (!resources) resources = { wood: 0, stone: 0, iron: 0 };
                        const thresholds = {};
                        const candidate = RESOURCES.some(r => {
                            thresholds[r.key] = Math.max(0, parseInt(GPM.storage.get(`goldalert_threshold_${r.key}`, 10000), 10) || 0);
                            return resources[r.key] >= thresholds[r.key] && (capacity === null ? 0 : capacity) >= minCapacity;
                        });
                        let market = null;
                        if (candidate) { try { market = await this.getMarketData(town.id); } catch (e) { market = null; } }
                        const sellable = {};
                        const demand = {};
                        const offers = {};
                        RESOURCES.forEach(r => {
                            const threshold = thresholds[r.key] !== undefined ? thresholds[r.key] : Math.max(0, parseInt(GPM.storage.get(`goldalert_threshold_${r.key}`, 10000), 10) || 0);
                            const marketDemand = market && market[r.key] ? market[r.key].demand : resources[r.key];
                            demand[r.key] = marketDemand;
                            const amount = Math.min(resources[r.key], marketDemand, capacity === null ? 0 : capacity);
                            sellable[r.key] = resources[r.key] >= threshold && (capacity === null ? 0 : capacity) >= minCapacity ? amount : 0;
                            if (sellable[r.key] > 0) alerts.push(`${town.name}: ${r.icon} ${r.label} ${resources[r.key].toLocaleString('nl-NL')}`);
                        });
                        rows.push({ town, resources, capacity, sellable, demand, market, offers, gold: this.getTownGold(town.id) });
                        doneRows.push(rows[rows.length - 1]);
                        if (townIndex % 3 === 0 || townIndex === towns.length) {
                            this.logActivity(`Scan bezig: ${townIndex}/${towns.length} steden`, 'info');
                            refreshProgress();
                        }
                    }
                    this.renderTable(rows);
                    const signature = alerts.slice().sort().join('|');
                    if (alerts.length && signature !== this.lastAlertSignature) {
                        GPM.notify(`${alerts.length} verkoopkans${alerts.length === 1 ? '' : 'en'} gedetecteerd.`, { type: 'success', title: 'Gold Alert' });
                        rows.forEach(row => {
                            const parts = RESOURCES.filter(r => row.sellable[r.key] > 0)
                                .map(r => {
                                    const offer = row.offers && row.offers[r.key];
                                    const goldText = offer ? ` → ≈${offer.gold.toLocaleString('nl-NL')} goud` : '';
                                    return `${r.label} ${row.resources[r.key].toLocaleString('nl-NL')} (marktvraag ${Number(row.demand[r.key] || 0).toLocaleString('nl-NL')}, verkoopbaar ${row.sellable[r.key].toLocaleString('nl-NL')}${goldText})`;
                                });
                            if (!parts.length) return;
                            const totalGold = RESOURCES.reduce((sum, r) => sum + (row.offers && row.offers[r.key] ? row.offers[r.key].gold : 0), 0);
                            const gold = this.getTownGold(row.town.id);
                            const goldText = gold === null ? '' : ` · Goudbalans ${gold.toLocaleString('nl-NL')}`;
                            const totalText = totalGold > 0 ? ` · Totaal ≈${totalGold.toLocaleString('nl-NL')} goud` : '';
                            GPM.log('GoldAlert', `💰 ${row.town.name} — ${parts.join(' · ')} · Cap. ${row.capacity.toLocaleString('nl-NL')}${totalText}${goldText}`, 'success');
                        });
                        if (GPM.storage.get('goldalert_notify_desktop', true) && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                            try { new Notification('Gold Alert', { body: alerts.slice(0, 3).join('\n') + (alerts.length > 3 ? `\n…en ${alerts.length - 3} meer` : '') }); } catch (e) {}
                        }
                    }
                    this.lastAlertSignature = signature;
                    this.alertTownNames = [...new Set(alerts.map(a => String(a).split(':')[0].trim()).filter(Boolean))];
                    this.lastRows = rows;
                    this.lastAlertRows = rows
                        .filter(row => RESOURCES.some(r => row.sellable && row.sellable[r.key] > 0))
                        .sort((a, b) => this.rowTotalSellable(b) - this.rowTotalSellable(a));
                    this.updateGoldAlarm();
                    this.logActivity(`Scan klaar: ${rows.length} steden, ${alerts.length} kansen`, alerts.length ? 'success' : 'info');
                } catch (error) {
                    this.logActivity(`Scan mislukt: ${error.message}`, 'error');
                    GPM.log('GoldAlert', `Scan mislukt: ${error.message}`, 'error');
                } finally {
                    this.scanning = false;
                    this.scheduleNextScan();
                }
            },

            renderTable: function(rows) {
                const summaryEl = document.getElementById('goldalert-summary');
                const tableEl = document.getElementById('goldalert-table');
                if (!summaryEl || !tableEl) return;
                const alertCount = rows.reduce((n, row) => n + RESOURCES.filter(r => row.sellable[r.key] > 0).length, 0);
                summaryEl.textContent = `${rows.length} steden gelezen · ${alertCount} drempel-overschrijdingen`;
                if (!rows.length) { tableEl.innerHTML = ''; return; }
                const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
                tableEl.innerHTML = `<table class="gm-table" style="width:100%; font-size:11px;">
                    <thead><tr><th>Stad</th><th>Capaciteit</th><th>💰 Goud</th>${RESOURCES.map(r => `<th><span style="display:inline-block;width:25px;height:20px;background:url(https://gpzz.innogamescdn.com/images/game/autogenerated/layout/layout_74c2e47.png) no-repeat ${r.sprite};"></span> ${r.label}</th>`).join('')}</tr></thead>
                    <tbody>${rows.map(row => `<tr>
                        <td>${esc(row.town.name)}</td>
                        <td>${row.capacity === null ? '–' : row.capacity.toLocaleString('nl-NL')}</td>
                        <td style="font-weight:700;color:#ffd54f;">${row.gold === null || row.gold === undefined ? '–' : row.gold.toLocaleString('nl-NL')}</td>
                        ${RESOURCES.map(r => {
                            const alert = row.sellable[r.key] > 0;
                            const demand = row.demand && row.demand[r.key] !== undefined ? row.demand[r.key] : row.resources[r.key];
                            const offer = row.offers && row.offers[r.key];
                            const tip = `Marktvraag: ${Number(demand).toLocaleString('nl-NL')}${offer ? ` · ≈${offer.gold.toLocaleString('nl-NL')} goud` : ''}`;
                            return `<td style="${alert ? 'color:#ffd54f;font-weight:700;' : ''}" title="${tip}">${row.resources[r.key].toLocaleString('nl-NL')}${alert ? ` <small>(~${row.sellable[r.key].toLocaleString('nl-NL')}${offer ? ` →${offer.gold}g` : ''}) <button class="gm-gold-fetch" data-town="${row.town.id}" data-res="${r.key}" data-amount="${row.sellable[r.key]}" title="Gold-waarde ophalen (1 request)" style="background:rgba(255,213,79,0.15);border:1px solid #ffd54f;color:#ffd54f;border-radius:3px;padding:0 3px;font-size:9px;cursor:pointer;line-height:1.4;vertical-align:1px;">💰</button></small>` : ''}</td>`;
                        }).join('')}
                    </tr>`).join('')}</tbody></table>`;
                tableEl.onclick = (e) => {
                    const btn = e.target.closest('.gm-gold-fetch');
                    if (!btn) return;
                    e.preventDefault();
                    this.fetchGoldOffer(btn.getAttribute('data-town'), btn.getAttribute('data-res'), parseInt(btn.getAttribute('data-amount'), 10) || 0, btn);
                };
            },

            rowTotalGold: function(row) {
                return RESOURCES.reduce((sum, r) => sum + (row.offers && row.offers[r.key] ? row.offers[r.key].gold : 0), 0);
            },

            rowTotalSellable: function(row) {
                return RESOURCES.reduce((sum, r) => sum + (row.sellable ? (row.sellable[r.key] || 0) : 0), 0);
            },

            // Expliciete gebruikersklik = exact één requestOffer voor één stad+resource. Geen polling.
            fetchGoldOffer: async function(townId, resourceKey, sellableAmount, btn) {
                if (!GPM_API.isAdvisorActive || !GPM_API.isAdvisorActive('curator')) {
                    this.logActivity('Curator (premium) vereist.', 'warn');
                    return;
                }
                const row = (this.lastRows || this.lastAlertRows || []).find(r => String(r.town.id) === String(townId));
                if (!row) return;
                row.offers = row.offers || {};
                if (row.offers[resourceKey]) { this.updateGoldAlarm(); this.renderTable(this.lastRows || []); return; }
                if (btn) { btn.style.opacity = '0.5'; btn.style.pointerEvents = 'none'; }
                try {
                    const offer = await this.requestGoldOffer(townId, resourceKey, sellableAmount);
                    row.offers[resourceKey] = offer || null;
                    const goldTxt = offer ? `≈${offer.gold.toLocaleString('nl-NL')}g` : 'geen bod';
                    this.logActivity(`💰 ${row.town.name} ${resourceKey}: ${goldTxt}`, offer ? 'success' : 'warn');
                } catch (e) {
                    this.logActivity(`Offer ophalen mislukt: ${e.message}`, 'error');
                } finally {
                    if (btn) { btn.style.opacity = ''; btn.style.pointerEvents = ''; }
                    this.updateGoldAlarm();
                    this.renderTable(this.lastRows || []);
                }
            },

            // ---------- Paneel linksonder ----------
            initGoldAlarm: function() {
                if (document.getElementById('gm-gold-alarm')) return;
                const alarm = document.createElement('div');
                alarm.id = 'gm-gold-alarm';
                alarm.style.cssText = 'display:none;width:430px;max-height:260px;background:rgba(22,24,36,0.95);border:1px solid #f9a825;border-radius:6px;color:#fff;font-size:11px;cursor:pointer;overflow:hidden;';
                alarm.innerHTML = '<div class="gm-alarm-header" style="padding:0;font-weight:700;color:#ffd54f;border-bottom:1px solid #f9a825;cursor:pointer;"><div style="padding:6px 10px;display:flex;justify-content:space-between;align-items:center;gap:6px;">💰 Gold Alert <button id="gm-gold-alarm-scan" title="Nu scannen" style="background:rgba(255,255,255,0.12);border:1px solid #ffd54f;color:#ffd54f;border-radius:4px;padding:1px 7px;font-size:11px;cursor:pointer;line-height:1.2;">🔍</button></div><div onclick="event.stopPropagation()" style="display:flex;align-items:center;padding:3px 10px 4px;font-size:10px;font-weight:600;opacity:.9;border-top:1px solid rgba(255,213,79,0.25);"><span style="flex:1;min-width:0;">Stad</span><span style="width:68px;text-align:right;" title="Hout"><span style="display:inline-block;width:25px;height:20px;background:url(https://gpzz.innogamescdn.com/images/game/autogenerated/layout/layout_74c2e47.png) no-repeat 0 -671px;"></span></span><span style="width:68px;text-align:right;" title="Steen"><span style="display:inline-block;width:25px;height:20px;background:url(https://gpzz.innogamescdn.com/images/game/autogenerated/layout/layout_74c2e47.png) no-repeat -698px -647px;"></span></span><span style="width:68px;text-align:right;" title="Zilver"><span style="display:inline-block;width:25px;height:20px;background:url(https://gpzz.innogamescdn.com/images/game/autogenerated/layout/layout_74c2e47.png) no-repeat -648px -647px;"></span></span></div></div><div id="gm-gold-alarm-list" style="max-height:125px;overflow-y:auto;padding:2px 4px;"></div>';
                alarm.addEventListener('click', e => {
                    if (e.target.closest('.gm-alarm-header')) return;
                    const main = window.GrepoMain;
                    if (main && typeof main.openGmPanel === 'function') main.openGmPanel();
                });
                const header = alarm.querySelector('.gm-alarm-header');
                if (header) header.addEventListener('click', () => this.openGoldExchange());
                const scanBtn = alarm.querySelector('#gm-gold-alarm-scan');
                if (scanBtn) scanBtn.addEventListener('click', e => {
                    e.preventDefault(); e.stopPropagation();
                    if (!this.scanning) this.scan();
                });
                const goldList = alarm.querySelector('#gm-gold-alarm-list');
                if (goldList) goldList.addEventListener('click', e => {
                    const btn = e.target.closest('.gm-gold-fetch');
                    if (!btn) return;
                    e.preventDefault(); e.stopPropagation();
                    this.fetchGoldOffer(btn.getAttribute('data-town'), btn.getAttribute('data-res'), parseInt(btn.getAttribute('data-amount'), 10) || 0, btn);
                });
                GPM.bindHoverTip(alarm, 'Klik op de kop voor Marktplaats (Goudwissel/Verkoop) of op een regel voor die stad, of op het paneel voor GM-paneel');
                const list = alarm.querySelector('#gm-gold-alarm-list');
                if (list) list.addEventListener('click', e => {
                    const el = e.target.closest('[data-gold-town]');
                    if (!el) return;
                    e.stopPropagation();
                    this.goToGoldExchange(Number(el.dataset.goldTown));
                });
                GPM.getAlarmStack().appendChild(alarm);
            },

            getTownInfo: function(townId) {
                const uw = GPM_API.getUW();
                const info = { id: townId, name: `Stad ${townId}`, x: 0, y: 0 };
                let town = null;
                if (uw && uw.ITowns && typeof uw.ITowns.getTown === 'function') {
                    try { town = uw.ITowns.getTown(townId); } catch (e) { town = null; }
                }
                if (!town && uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    const collection = uw.ITowns.getTowns() || {};
                    town = collection[townId] || collection[String(townId)] || null;
                }
                if (!town && uw && uw.MM && typeof uw.MM.getModels === 'function') {
                    const models = uw.MM.getModels().Town || {};
                    town = models[townId] || models[String(townId)] || null;
                }
                if (town) {
                    const attrs = town.attributes || {};
                    info.name = town.name || (town.getName && town.getName()) || attrs.name || info.name;
                    info.x = Number(attrs.x !== undefined ? attrs.x : attrs.ix) || 0;
                    info.y = Number(attrs.y !== undefined ? attrs.y : attrs.iy) || 0;
                }
                return info;
            },

            // Native stad-wissel: de game handelt clicks op .gp_town_link af
            // (zelfde mechanisme als town-links in reports/forum).
            switchToTownViaLink: function(townId) {
                const uw = GPM_API.getUW();
                const doc = uw && uw.document ? uw.document : document;
                const info = this.getTownInfo(townId);
                const payload = btoa(JSON.stringify({
                    id: townId,
                    ix: info.x,
                    iy: info.y,
                    tp: 'town',
                    name: info.name
                }));
                const a = doc.createElement('a');
                a.href = '#' + payload;
                a.className = 'gp_town_link';
                a.style.display = 'none';
                (doc.body || document.body).appendChild(a);
                a.click();
                setTimeout(() => { try { a.remove(); } catch (e) {} }, 500);
                GPM.log('GoldAlert', `Stad-wissel ${townId} via gp_town_link...`, 'info');
            },

            switchToTown: function(townId) {
                const uw = GPM_API.getUW();
                const current = uw && uw.Game ? parseInt(uw.Game.townId, 10) : null;
                if (current === townId) return Promise.resolve(true);
                return new Promise((resolve) => {
                    let done = false;
                    let poll = null;
                    const finish = ok => {
                        if (done) return;
                        done = true;
                        if (poll) clearInterval(poll);
                        cleanup();
                        resolve(ok);
                    };
                    const cleanup = () => {
                        clearTimeout(timer);
                        try {
                            const ge = uw && uw.GameEvents && uw.GameEvents.town && uw.GameEvents.town.town_switch;
                            const obs = uw && uw.$ && uw.$.Observer;
                            if (ge && obs) obs(ge).unsubscribe('gm_goldalert_switch');
                        } catch (e) {}
                    };
                    const timer = setTimeout(() => finish(false), 10000);
                    poll = setInterval(() => {
                        const gid = uw && uw.Game ? parseInt(uw.Game.townId, 10) : null;
                        if (gid === townId) finish(true);
                    }, 400);
                    try {
                        const ge = uw && uw.GameEvents && uw.GameEvents.town && uw.GameEvents.town.town_switch;
                        const obs = uw && uw.$ && uw.$.Observer;
                        if (ge && obs) obs(ge).subscribe('gm_goldalert_switch', () => finish(true));
                    } catch (e) {}
                    try {
                        if (GPM.switchToTownViaList(townId)) {
                            GPM.log('GoldAlert', `Stad ${townId} gewisseld via town_groups_list`, 'info');
                            return;
                        }
                    } catch (e) {}
                    try {
                        this.switchToTownViaLink(townId);
                        return;
                    } catch (e) {
                        GPM.log('GoldAlert', `gp_town_link fout: ${e.message}`, 'warn');
                    }
                    try {
                        if (uw && uw.gpAjax && typeof uw.gpAjax.ajaxGet === 'function') {
                            GPM.log('GoldAlert', `Stad-wissel ${townId} via gpAjax (fallback)...`, 'info');
                            uw.gpAjax.ajaxGet('index', 'switch_town', { town_id: townId }, true, function(a, b) {
                                GPM.log('GoldAlert', `switch_town response: ${JSON.stringify(a).slice(0, 300)}`, 'info');
                            });
                            return;
                        }
                    } catch (e) {
                        GPM.log('GoldAlert', `gpAjax switch fout: ${e.message}`, 'warn');
                    }
                    const li = document.querySelector(`#fto_town_list li.town${townId}`);
                    if (!li) { finish(false); return; }
                    const target = li.querySelector('a') || li;
                    target.click();
                });
            },

            goToGoldExchange: async function(townId) {
                try {
                    const uw = GPM_API.getUW();
                    const ok = await this.switchToTown(townId);
                    if (!ok) {
                        GPM.log('GoldAlert', `Stad ${townId} niet gevonden in stedentabel of wisselen mislukt.`, 'warn');
                        return;
                    }
                    await new Promise(resolve => setTimeout(resolve, 600));
                    const marketFactory = uw && uw.MarketWindowFactory;
                    if (marketFactory && typeof marketFactory.openMarketWindow === 'function') {
                        marketFactory.openMarketWindow();
                        await new Promise(resolve => setTimeout(resolve, 1200));
                        this.openGoldTab();
                    } else {
                        const factory = uw && uw.TownOverviewWindowFactory;
                        if (factory && typeof factory.openTradeOverview === 'function') {
                            factory.openTradeOverview();
                            await new Promise(resolve => setTimeout(resolve, 800));
                            this.openGoldTab();
                        }
                    }
                } catch (e) {
                    GPM.log('GoldAlert', `Stad wisselen mislukt: ${e.message}`, 'warn');
                }
            },

            openGoldTab: function() {
                try {
                    const container = document.querySelector('#premium_exchange .gp_captions_container, .gp_captions_container');
                    if (!container) return;
                    const captions = container.querySelectorAll('.gp_page_caption');
                    for (const cap of captions) {
                        const text = (cap.textContent || '').trim().toLowerCase();
                        if (text.includes('goud') || text.includes('gold') || text.includes('verkoop')) {
                            const clickable = cap.querySelector('a, .gp_caption, [class*="caption"]') || cap;
                            clickable.click();
                            return;
                        }
                    }
                    for (const cap of captions) {
                        const text = (cap.textContent || '').trim().toLowerCase();
                        if ((text === 'goud' || text === 'gold' || text.includes('goudbeurs') || text.includes('gold exchange')) && cap.children.length <= 2) {
                            cap.click();
                            return;
                        }
                    }
                } catch (e) {}
            },

            openGoldExchangeWindowTab: function() {
                try {
                    const tabs = document.querySelectorAll('.js-tabs_container .tab');
                    for (const tab of tabs) {
                        const mid = tab.querySelector('.middle');
                        const text = ((mid && mid.textContent) || tab.textContent || '').trim().toLowerCase();
                        if (text.includes('goudwissel') || text.includes('gold exchange') || text.includes('goudbeurs')) {
                            tab.click();
                            return true;
                        }
                    }
                } catch (e) {}
                return false;
            },

            openGoldExchange: async function() {
                try {
                    const uw = GPM_API.getUW();
                    const factory = uw && uw.MarketWindowFactory;
                    if (!factory || typeof factory.openMarketWindow !== 'function') {
                        GPM.log('GoldAlert', 'MarketWindowFactory niet beschikbaar', 'warn');
                        return;
                    }
                    factory.openMarketWindow();
                    await new Promise(resolve => setTimeout(resolve, 1200));
                    this.openGoldExchangeWindowTab();
                    await new Promise(resolve => setTimeout(resolve, 600));
                    this.openGoldTab();
                } catch (e) {
                    GPM.log('GoldAlert', `Goudwissel openen mislukt: ${e.message}`, 'warn');
                }
            },

            updateGoldAlarm: function() {
                const alarm = document.getElementById('gm-gold-alarm');
                if (!alarm) return;
                const enabled = GPM.storage.get('goldalert_enabled', false) && GPM.isModuleEnabled('GoldAlert');
                alarm.style.display = enabled ? 'block' : 'none';
                if (!enabled) return;
                const list = alarm.querySelector('#gm-gold-alarm-list');
                if (!list) return;
                const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
                const rows = this.lastAlertRows || [];
                if (!rows.length) {
                    list.innerHTML = '<div style="padding:5px 8px;color:#9e9e9e;">Geen verkoopkansen gevonden</div>';
                    alarm.style.borderColor = '#444';
                    return;
                }
                alarm.style.borderColor = '#f9a825';
                list.innerHTML = rows.map(row => {
                    const cells = RESOURCES.map(r => {
                        const amt = row.sellable && row.sellable[r.key] > 0 ? row.sellable[r.key] : 0;
                        const offer = row.offers && row.offers[r.key];
                        const goldTxt = offer ? ` ≈${offer.gold.toLocaleString('nl-NL')}g` : '';
                        const fetched = !!(row.offers && row.offers[r.key]);
                        return `<span class="gm-gold-fetch" data-town="${row.town.id}" data-res="${r.key}" data-amount="${amt}" title="${r.label}: ~${amt}${fetched ? ' · ≈' + (offer ? offer.gold.toLocaleString('nl-NL') : '0') + 'g' : ' · klik voor gold-waarde (1 request)'}" style="width:68px;text-align:right;cursor:${amt > 0 ? 'pointer' : 'default'};color:${amt > 0 ? '#ffd54f' : '#3a3f4d'};font-weight:${amt > 0 ? '700' : '400'};">${amt > 0 ? '~' + amt.toLocaleString('nl-NL') + goldTxt + ' <span style="font-size:9px;opacity:.8;">💰</span>' : '–'}</span>`;
                    }).join('');
                    const tip = RESOURCES.map(r => `${r.label}: ~${(row.sellable && row.sellable[r.key]) || 0}`).join(' · ') + ` · Cap. ${row.capacity === null ? '–' : row.capacity.toLocaleString('nl-NL')}`;
                    return `<div title="${esc(tip)}" style="display:flex;align-items:center;padding:2px 6px;border-bottom:1px solid rgba(255,255,255,0.06);font-size:11px;white-space:nowrap;"><b data-gold-town="${row.town.id}" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:#ffd54f;cursor:pointer;text-decoration:underline dotted;font-weight:600;">${esc(row.town.name)}</b>${cells}</div>`;
                }).join('');
            },

            logActivity: function(message, type = 'info') {
                const logEl = document.getElementById('goldalert-log');
                if (logEl) {
                    if (logEl.children.length === 1 && /Wachten op start/.test(logEl.firstElementChild ? logEl.firstElementChild.textContent : '')) logEl.innerHTML = '';
                    const timestamp = new Date().toLocaleTimeString();
                    const div = document.createElement('div');
                    div.className = `gm-log-entry gm-log-${type}`;
                    div.textContent = `[${timestamp}] ${message}`;
                    logEl.appendChild(div);
                    while (logEl.children.length > 100) logEl.removeChild(logEl.firstChild);
                    logEl.scrollTop = logEl.scrollHeight;
                }
                GPM.log('GoldAlert', message, type);
            },

            clearLog: function() {
                const logEl = document.getElementById('goldalert-log');
                if (logEl) logEl.innerHTML = '<div>Log gewist.</div>';
            },

            onEnable: function() { this.addUITab(); },
            onDisable: function() { this.stop(); }
        };

        GPM_GoldAlert.gameOnly = true;



        if (typeof GPM_GoldAlert.init === 'function') {
            try { GPM_GoldAlert.init(); GPM_GoldAlert.initialized = true; }
            catch (e) { console.error('[GoldAlert] Init failed:', e); }
        }

        console.log('[GoldAlert] Module loaded');
        return GPM_GoldAlert;
    });

    GPM_whenReady('CultureAlert', () => {
        const GPM_CultureAlert = {
            enabled: false,
            timer: null,
            scanning: false,
            lastRows: [],
            REFRESH_SECONDS: 20,

            init: function() {
                if (!GPM_API.isAdvisorActive('curator')) {
                    GPM.log('CultureAlert', 'Curator niet actief — module uitgeschakeld', 'warn');
                    this.enabled = false;
                    GPM.storage.set('culturealert_enabled', false);
                    setTimeout(() => this.addUITab(), 600);
                    return;
                }
                // Eenmalige migratie van oude FeestenFixed-keys
                if (GPM.storage.get('culturealert_enabled', null) === null && GPM.storage.get('feesten_enabled', null) !== null) {
                    GPM.storage.set('culturealert_enabled', GPM.storage.get('feesten_enabled'));
                    GPM.storage.delete('feesten_enabled');
                }
                if (GPM.storage.get('module_culturealert', null) === null && GPM.storage.get('module_feestenfixed', null) !== null) {
                    GPM.storage.set('module_culturealert', GPM.storage.get('module_feestenfixed'));
                    GPM.storage.delete('module_feestenfixed');
                }
                this.enabled = GPM.storage.get('culturealert_enabled', false);
                GPM.log('CultureAlert', 'Module initialized', 'success');
                setTimeout(() => {
                    this.addUITab();
                    this.initCultureAlertPanel();
                    this.updateCultureAlertPanel();
                    if (this.enabled) this.start();
                }, 600);
            },

            addUITab: function() {
                if (document.getElementById('gm-tab-culturealert')) return;

                GPM_UI.addTab('culturealert', '🎉 Culture Alert', `
                    <div class="gm-section">
                        <div class="gm-section-title">🎉 Culture Alert Status</div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <span style="font-weight:600;">Status:</span>
                            <span id="culturealert-status-badge" class="gm-badge ${this.enabled ? 'gm-badge-success' : 'gm-badge-idle'}">
                                ${this.enabled ? 'ACTIEF' : 'INACTIEF'}
                            </span>
                        </div>
                        ${GPM_UI.createToggle('Culture Alert Inschakelen', 'culturealert_enabled', false, enabled => this.setEnabled(enabled))}
                        <div style="margin-top:10px;">
                            ${GPM_UI.createButton('🔍 Nu scannen', () => this.refresh(), 'gm-button', 'width:100%;')}
                        </div>
                        <div class="gm-muted">Toont eigen steden waar Stadsfeest of Theater nog geactiveerd kan worden. Read-only: activeren gebeurt handmatig.</div>
                    </div>
                    <div class="gm-section">
                        <div class="gm-section-title">🏘 Steden met activering</div>
                        <div id="culturealert-town-list" class="gm-muted">Nog geen scan uitgevoerd.</div>
                    </div>
                    <div class="gm-section">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                            <div class="gm-section-title" style="margin:0;">📋 Activiteit Log</div>
                            ${GPM_UI.createButton('Wissen', () => this.clearLog(), 'gm-button gm-button-secondary', 'font-size:10px; padding:2px 6px;')}
                        </div>
                        <div id="culturealert-log" class="gm-log-container">
                            <div>Wachten op start...</div>
                        </div>
                    </div>
                `);
            },

            setEnabled: function(enabled) {
                this.enabled = !!enabled;
                GPM.storage.set('culturealert_enabled', this.enabled);
                const badge = document.getElementById('culturealert-status-badge');
                if (badge) {
                    badge.className = `gm-badge ${this.enabled ? 'gm-badge-success' : 'gm-badge-idle'}`;
                    badge.textContent = this.enabled ? 'ACTIEF' : 'INACTIEF';
                }
                this.updateCultureAlertPanel();
                if (this.enabled) this.start(); else this.stop();
            },

            start: function() {
                if (this.timer || !GPM.isModuleEnabled('CultureAlert')) return;
                GPM.log('CultureAlert', 'CultureAlert started', 'success');
                this.refresh();
                this.timer = setInterval(() => this.refresh(), this.REFRESH_SECONDS * 1000);
            },

            stop: function() {
                if (this.timer) { clearInterval(this.timer); this.timer = null; }
                GPM.log('CultureAlert', 'CultureAlert stopped', 'info');
            },

            getAllTowns: function() {
                const uw = GPM_API.getUW();
                const towns = [];
                if (uw && uw.ITowns && typeof uw.ITowns.getTowns === 'function') {
                    try {
                        Object.values(uw.ITowns.getTowns()).forEach(t => {
                            if (!t) return;
                            let id = null, name = null, theater = null, academy = null, x = 0, y = 0;
                            try { id = t.getId ? t.getId() : (t.id || (t.attributes && t.attributes.id)); } catch (e) {}
                            try { name = t.getName ? t.getName() : (t.name || (t.attributes && t.attributes.name)); } catch (e) {}
                            try {
                                const b = typeof t.buildings === 'function' ? t.buildings() : null;
                                const attrs = (b && b.attributes) ? b.attributes : (t.attributes || {});
                                theater = attrs.theater;
                                academy = attrs.academy;
                                if ((theater === undefined || theater === null) && b && typeof b.getBuildingLevel === 'function') {
                                    theater = b.getBuildingLevel('theater');
                                }
                                if ((academy === undefined || academy === null) && b && typeof b.getBuildingLevel === 'function') {
                                    academy = b.getBuildingLevel('academy');
                                }
                            } catch (e) {}
                            const a = t.attributes || {};
                            x = Number(a.x !== undefined ? a.x : a.ix) || 0;
                            y = Number(a.y !== undefined ? a.y : a.iy) || 0;
                            if (id) towns.push({ id: parseInt(id, 10), name: name || `Stad ${id}`, theater, academy, x, y });
                        });
                    } catch (e) {}
                }
                if (towns.length === 0 && uw && uw.MM && typeof uw.MM.getModels === 'function') {
                    const models = uw.MM.getModels().Town || {};
                    Object.values(models).forEach(t => {
                        if (!t) return;
                        const a = t.attributes || {};
                        const id = t.id || a.id;
                        const name = (typeof t.get === 'function' ? t.get('name') : a.name) || `Stad ${id}`;
                        let mTheater = null, mAcademy = null;
                        try {
                            const b = typeof t.buildings === 'function' ? t.buildings() : null;
                            const attrs = (b && b.attributes) ? b.attributes : (t.attributes || {});
                            mTheater = attrs.theater !== undefined ? attrs.theater : null;
                            mAcademy = attrs.academy !== undefined ? attrs.academy : null;
                            if (mTheater === null && b && typeof b.getBuildingLevel === 'function') mTheater = b.getBuildingLevel('theater');
                            if (mAcademy === null && b && typeof b.getBuildingLevel === 'function') mAcademy = b.getBuildingLevel('academy');
                        } catch (e) {}
                        if (id) towns.push({ id: parseInt(id, 10), name, theater: mTheater, academy: mAcademy, x: 0, y: 0 });
                    });
                }
                return towns;
            },

            getCelebrations: function() {
                const uw = GPM_API.getUW();
                if (!uw || !uw.MM || typeof uw.MM.getModels !== 'function') return [];
                try {
                    const list = uw.MM.getModels().Celebration;
                    return list ? Object.values(list) : [];
                } catch (e) { return []; }
            },

            hasCelebration: function(celebrations, townId, celebrationType) {
                return celebrations.some(c => {
                    if (!c) return false;
                    const a = c.attributes || {};
                    const tid = a.town_id !== undefined ? a.town_id
                        : (typeof c.get === 'function' ? c.get('town_id') : null);
                    const ct = a.celebration_type !== undefined ? a.celebration_type
                        : (a.type !== undefined ? a.type
                        : (typeof c.get === 'function' ? (c.get('celebration_type') || c.get('type')) : null));
                    return Number(tid) === Number(townId) && ct === celebrationType;
                });
            },

            refresh: async function() {
                if (this.scanning) return;
                if (!GPM_API.isAdvisorActive('curator')) { return; }
                this.scanning = true;
                try {
                    const celebrations = this.getCelebrations();
                    const rows = [];
                    this.getAllTowns().forEach(town => {
                        const theaterLevel = town.theater;
                        const academyLevel = Number(town.academy) || 0;
                        const partyActive = this.hasCelebration(celebrations, town.id, 'party');
                        const theaterActive = this.hasCelebration(celebrations, town.id, 'theater');
                        const possibleTheater = theaterLevel !== null && theaterLevel !== undefined && theaterLevel === 1;
                        const actions = [];
                        if (possibleTheater && !theaterActive) actions.push('🎭 Theater');
                        if (!partyActive && academyLevel >= 30) actions.push('🎉 Stadsfeest');
                        if (actions.length) rows.push({ town, actions });
                    });
                    this.lastRows = rows;
                    this.updateCultureAlertPanel();
                    this.renderTownList();
                    this.logActivity(`Scan klaar: ${rows.length} stad${rows.length === 1 ? '' : 'en'} met activering`, rows.length ? 'success' : 'info');
                } catch (error) {
                    this.logActivity(`Scan mislukt: ${error.message}`, 'error');
                    GPM.log('CultureAlert', `Scan mislukt: ${error.message}`, 'error');
                } finally {
                    this.scanning = false;
                }
            },

            initCultureAlertPanel: function() {
                if (document.getElementById('gm-culturealert-panel')) return;
                const panel = document.createElement('div');
                panel.id = 'gm-culturealert-panel';
                panel.style.cssText = 'display:none;width:310px;max-height:190px;background:rgba(22,24,36,0.95);border:1px solid #ab47bc;border-radius:6px;color:#fff;font-size:11px;cursor:pointer;overflow:hidden;';
                panel.innerHTML = '<div class="gm-alarm-header" style="padding:6px 10px;font-weight:700;color:#ce93d8;border-bottom:1px solid #ab47bc;cursor:pointer;">🎉 Culture Alert</div><div id="gm-culturealert-list" style="max-height:105px;overflow-y:auto;padding:2px 4px;"></div>';
                panel.addEventListener('click', e => {
                    if (e.target.closest('.gm-alarm-header')) return;
                    const main = window.GrepoMain;
                    if (main && typeof main.openGmPanel === 'function') main.openGmPanel();
                });
                const header = panel.querySelector('.gm-alarm-header');
                if (header) header.addEventListener('click', () => this.openAgora());
                GPM.bindHoverTip(panel, 'Klik op de kop voor Agora of op het paneel voor GM-paneel');
                const list = panel.querySelector('#gm-culturealert-list');
                if (list) list.addEventListener('click', e => {
                    const row = e.target.closest('[data-culture-town]');
                    if (row && GPM.switchToTownViaList(Number(row.dataset.cultureTown))) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                    }
                    if (e.target.closest('a.gp_town_link')) e.stopPropagation();
                });
                GPM.getAlarmStack().appendChild(panel);
            },

            openAgora: function() {
                try {
                    const uw = GPM_API.getUW();
                    const factory = uw && uw.PlaceWindowFactory;
                    if (factory && typeof factory.openPlaceWindow === 'function') {
                        factory.openPlaceWindow('culture');
                    } else {
                        GPM.log('CultureAlert', 'PlaceWindowFactory niet beschikbaar', 'warn');
                    }
                } catch (e) {
                    GPM.log('CultureAlert', `Agora openen mislukt: ${e.message}`, 'warn');
                }
            },

            townLink: function(row) {
                const t = row.town;
                const payload = { id: t.id, ix: t.x || 0, iy: t.y || 0, tp: 'town', name: t.name };
                const enc = btoa(JSON.stringify(payload));
                const name = String(t.name).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
                return `<a href="#${enc}" class="gp_town_link" style="color:#81d4fa;">${name}</a>`;
            },

            updateCultureAlertPanel: function() {
                const panel = document.getElementById('gm-culturealert-panel');
                if (!panel) return;
                const enabled = GPM.storage.get('culturealert_enabled', false) && GPM.isModuleEnabled('CultureAlert');
                panel.style.display = enabled ? 'block' : 'none';
                if (!enabled) return;
                const list = panel.querySelector('#gm-culturealert-list');
                if (!list) return;
                if (!this.lastRows || !this.lastRows.length) {
                    list.innerHTML = '<div style="padding:5px 8px;color:#9e9e9e;">Alle SFs en theaters in gebruik</div>';
                    panel.style.borderColor = '#444';
                    return;
                }
                panel.style.borderColor = '#ab47bc';
                list.innerHTML = this.lastRows.map(row =>
                    `<div data-culture-town="${row.town.id}" style="padding:3px 6px;border-bottom:1px solid rgba(255,255,255,0.06);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;">${this.townLink(row)} — <span style="color:#e1bee7;">${row.actions.join(' · ')}</span></div>`
                ).join('');
            },

            renderTownList: function() {
                const el = document.getElementById('culturealert-town-list');
                if (!el) return;
                if (!this.lastRows || !this.lastRows.length) {
                    el.textContent = 'Geen steden met openstaande activeringen.';
                    el.className = 'gm-muted';
                    return;
                }
                el.className = '';
                if (!el.dataset.gmBound) {
                    el.dataset.gmBound = '1';
                    el.addEventListener('click', e => {
                        const row = e.target.closest('[data-culture-town]');
                        if (row && GPM.switchToTownViaList(Number(row.dataset.cultureTown))) {
                            e.preventDefault();
                            e.stopPropagation();
                        }
                    });
                }
                el.innerHTML = this.lastRows.map(row =>
                    `<div data-culture-town="${row.town.id}" style="padding:2px 0;border-bottom:1px solid rgba(255,255,255,0.05);cursor:pointer;">${this.townLink(row)} — <span style="color:#e1bee7;">${row.actions.join(' · ')}</span></div>`
                ).join('');
            },

            logActivity: function(message, type = 'info') {
                const logEl = document.getElementById('culturealert-log');
                if (logEl) {
                    if (logEl.children.length === 1 && /Wachten op start/.test(logEl.firstElementChild ? logEl.firstElementChild.textContent : '')) logEl.innerHTML = '';
                    const timestamp = new Date().toLocaleTimeString();
                    const div = document.createElement('div');
                    div.className = `gm-log-entry gm-log-${type}`;
                    div.textContent = `[${timestamp}] ${message}`;
                    logEl.appendChild(div);
                    while (logEl.children.length > 100) logEl.removeChild(logEl.firstChild);
                    logEl.scrollTop = logEl.scrollHeight;
                }
                GPM.log('CultureAlert', message, type);
            },

            clearLog: function() {
                const logEl = document.getElementById('culturealert-log');
                if (logEl) logEl.innerHTML = '<div>Log gewist.</div>';
            },

            onEnable: function() { this.addUITab(); },
            onDisable: function() { this.stop(); }
        };

        GPM_CultureAlert.gameOnly = true;



        if (typeof GPM_CultureAlert.init === 'function') {
            try { GPM_CultureAlert.init(); GPM_CultureAlert.initialized = true; }
            catch (e) { console.error('[CultureAlert] Init failed:', e); }
        }

        console.log('[CultureAlert] Module loaded');
        return GPM_CultureAlert;
    });
