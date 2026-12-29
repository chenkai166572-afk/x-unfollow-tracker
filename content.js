(() => {
  'use strict';

  const STORAGE_KEY = 'x_unfollow_tracker_v1';
  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings',
    'search', 'compose', 'intent', 'login', 'logout', 'tos', 'privacy', 'jobs'
  ]);

  let currentRoute = null; // { owner, ownerLower, mode: 'followers' | 'following' }
  let collected = new Map(); // handleLower -> { handle, name, followsYou }
  let observer = null;
  let scanTimer = null;
  let collapsed = false;
  let widgetEl = null;

  function parseRoute(pathname) {
    const m = pathname.match(/^\/([A-Za-z0-9_]{1,20})\/(followers|verified_followers|following)\/?$/i);
    if (!m) return null;
    const owner = m[1];
    const ownerLower = owner.toLowerCase();
    if (RESERVED.has(ownerLower)) return null;
    const rawMode = m[2].toLowerCase();
    const mode = rawMode === 'following' ? 'following' : 'followers';
    return { owner, ownerLower, mode, rawMode };
  }

  function extractUserFromCell(cell) {
    const links = cell.querySelectorAll('a[href^="/"][role="link"]');
    let handle = '';
    let name = '';
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/^\/([A-Za-z0-9_]{1,20})$/);
      if (!m) continue;
      const cand = m[1];
      if (RESERVED.has(cand.toLowerCase())) continue;
      const text = (a.innerText || '').trim();
      if (!handle) handle = cand;
      if (text && !text.startsWith('@') && !name) {
        name = text.split('\n')[0].trim();
      }
      if (text.startsWith('@')) {
        handle = text.slice(1).split(/\s/)[0].trim() || cand;
      }
    }
    if (!handle) return null;
    const followsYou = Boolean(cell.querySelector('[data-testid="userFollowIndicator"]'));
    return {
      handle,
      handleLower: handle.toLowerCase(),
      name: name || handle,
      followsYou
    };
  }

  function scanVisibleCells() {
    if (!currentRoute) return;
    // Strictly inspect primaryColumn only so sidebar "Who to follow" recommendations are NEVER mixed in.
    const primary = document.querySelector('[data-testid="primaryColumn"]');
    if (!primary) return;
    const cells = primary.querySelectorAll('[data-testid="UserCell"]');
    let changed = false;
    for (const cell of cells) {
      const u = extractUserFromCell(cell);
      if (!u || u.handleLower === currentRoute.ownerLower) continue;
      const prev = collected.get(u.handleLower);
      if (!prev || prev.followsYou !== u.followsYou || (u.name !== u.handle && prev.name === prev.handle)) {
        collected.set(u.handleLower, {
          handle: u.handle,
          name: u.name,
          followsYou: u.followsYou
        });
        changed = true;
      }
    }
    if (changed) updateWidget();
  }

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanVisibleCells();
    }, 180);
  }

  function readStore() {
    return new Promise((resolve) => {
      chrome.storage.local.get([STORAGE_KEY], (res) => {
        resolve(res[STORAGE_KEY] || { accounts: {}, lastAccount: '' });
      });
    });
  }

  function writeStore(data) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ [STORAGE_KEY]: data }, resolve);
    });
  }

  async function saveCurrentSnapshot() {
    if (!currentRoute) return;
    scanVisibleCells();
    const list = Array.from(collected.values());
    if (!list.length) {
      showStatus('当前还没读到列表，请先缓慢向下滚动加载');
      return;
    }

    const store = await readStore();
    if (!store.accounts) store.accounts = {};
    const key = currentRoute.ownerLower;
    if (!store.accounts[key]) {
      store.accounts[key] = {
        handle: currentRoute.owner,
        followersSnapshots: [],
        followingSnapshots: []
      };
    }
    const acct = store.accounts[key];
    acct.handle = currentRoute.owner;
    store.lastAccount = key;

    const snap = {
      id: 'snap_' + Date.now().toString(36),
      createdAt: Date.now(),
      source: currentRoute.rawMode,
      count: list.length,
      users: list
    };

    let summaryMsg = '';
    if (currentRoute.mode === 'followers') {
      const prev = acct.followersSnapshots[0];
      acct.followersSnapshots.unshift(snap);
      if (acct.followersSnapshots.length > 30) acct.followersSnapshots.length = 30;
      if (prev && Array.isArray(prev.users)) {
        const prevMap = new Map(prev.users.map((u) => [u.handle.toLowerCase(), u]));
        const curMap = new Map(list.map((u) => [u.handle.toLowerCase(), u]));
        let lost = 0;
        let gained = 0;
        for (const k of prevMap.keys()) if (!curMap.has(k)) lost++;
        for (const k of curMap.keys()) if (!prevMap.has(k)) gained++;
        summaryMsg = `已保存(${list.length}人) · 对比上次：少 ${lost} / 增 ${gained}`;
      } else {
        summaryMsg = `已保存首份粉丝快照（${list.length} 人）`;
      }
    } else {
      acct.followingSnapshots.unshift(snap);
      if (acct.followingSnapshots.length > 15) acct.followingSnapshots.length = 15;
      const notBack = list.filter((u) => !u.followsYou).length;
      summaryMsg = `已保存关注名单(${list.length}人) · 未回关 ${notBack} 人`;
    }

    await writeStore(store);
    showStatus(summaryMsg);
  }

  function showStatus(msg) {
    if (!widgetEl) return;
    const status = widgetEl.querySelector('.xut-status');
    if (status) {
      status.textContent = msg;
      status.style.display = 'block';
    }
  }

  function ensureWidget() {
    if (widgetEl) return;
    widgetEl = document.createElement('div');
    widgetEl.id = 'x-unfollow-tracker-widget';
    widgetEl.style.cssText = [
      'position:fixed', 'right:18px', 'bottom:18px', 'z-index:2147483640',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
      'font-size:13px', 'line-height:1.45', 'color:#f5f7fa',
      'background:rgba(21,28,40,0.94)', 'border:1px solid rgba(241,186,80,0.45)',
      'border-radius:14px', 'box-shadow:0 8px 28px rgba(0,0,0,0.38)',
      'backdrop-filter:blur(8px)', 'padding:12px 14px', 'width:262px',
      'box-sizing:border-box', 'user-select:none'
    ].join(';');

    widgetEl.innerHTML = `
      <div class="xut-head" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <strong style="font-size:13px;color:#fad27e;font-weight:700;">X 粉丝变动助手（只读）</strong>
        <button class="xut-toggle" type="button" style="background:transparent;border:none;color:#aeb7c4;cursor:pointer;font-size:12px;padding:2px 4px;">收起</button>
      </div>
      <div class="xut-body">
        <div class="xut-meta" style="color:#cfd6e0;font-size:12px;margin-bottom:6px;"></div>
        <div class="xut-count" style="font-size:15px;font-weight:700;color:#ffffff;margin-bottom:8px;"></div>
        <div style="font-size:11px;color:#9aa5b4;margin-bottom:10px;">手动慢慢往下滚即可自动记录，滚完到底部点保存，不触发风控。</div>
        <div style="display:flex;gap:8px;">
          <button class="xut-save" type="button" style="flex:1;background:#f1ba50;color:#2b1d05;border:none;border-radius:8px;padding:7px 10px;font-weight:700;cursor:pointer;font-size:12px;">保存快照</button>
          <button class="xut-reset" type="button" style="background:rgba(255,255,255,0.1);color:#e5e9f0;border:1px solid rgba(255,255,255,0.16);border-radius:8px;padding:7px 9px;cursor:pointer;font-size:12px;">清空</button>
        </div>
        <div class="xut-status" style="display:none;margin-top:8px;padding:6px 8px;border-radius:7px;background:rgba(41,174,140,0.18);color:#8ff0d2;font-size:11.5px;word-break:break-word;"></div>
      </div>
    `;

    widgetEl.querySelector('.xut-save').addEventListener('click', saveCurrentSnapshot);
    widgetEl.querySelector('.xut-reset').addEventListener('click', () => {
      collected.clear();
      scanVisibleCells();
      updateWidget();
      showStatus('已清空本次记录，重新扫描当前屏幕');
    });
    widgetEl.querySelector('.xut-toggle').addEventListener('click', () => {
      collapsed = !collapsed;
      widgetEl.querySelector('.xut-body').style.display = collapsed ? 'none' : 'block';
      widgetEl.querySelector('.xut-toggle').textContent = collapsed ? '展开' : '收起';
      widgetEl.style.width = collapsed ? 'auto' : '262px';
    });

    document.documentElement.appendChild(widgetEl);
  }

  function removeWidget() {
    if (widgetEl) {
      widgetEl.remove();
      widgetEl = null;
    }
  }

  function updateWidget() {
    if (!currentRoute) return;
    ensureWidget();
    const meta = widgetEl.querySelector('.xut-meta');
    const countEl = widgetEl.querySelector('.xut-count');
    const modeLabel = currentRoute.mode === 'followers' ? '粉丝列表' : '正在关注';
    meta.textContent = `@${currentRoute.owner} · ${modeLabel}`;
    const total = collected.size;
    if (currentRoute.mode === 'following') {
      let notBack = 0;
      for (const u of collected.values()) if (!u.followsYou) notBack++;
      countEl.textContent = `已记录 ${total} 人 · 未回关 ${notBack} 人`;
    } else {
      countEl.textContent = `已记录 ${total} 位粉丝`;
    }
  }

  function startWatching(route) {
    currentRoute = route;
    collected = new Map();
    ensureWidget();
    updateWidget();
    const status = widgetEl?.querySelector('.xut-status');
    if (status) status.style.display = 'none';
    scanVisibleCells();
    if (!observer) {
      observer = new MutationObserver(scheduleScan);
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  function stopWatching() {
    currentRoute = null;
    collected.clear();
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    removeWidget();
  }

  let lastPath = '';
  function checkRoute() {
    const path = location.pathname;
    if (path === lastPath) return;
    lastPath = path;
    const route = parseRoute(path);
    if (route) {
      startWatching(route);
    } else {
      stopWatching();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'GET_LIVE_SCAN') {
      scanVisibleCells();
      sendResponse({
        route: currentRoute,
        count: collected.size,
        users: Array.from(collected.values())
      });
    }
  });

  window.addEventListener('popstate', checkRoute);
  setInterval(checkRoute, 700);
  checkRoute();
})();
