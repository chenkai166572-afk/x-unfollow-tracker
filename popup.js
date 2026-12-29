(() => {
  'use strict';

  const STORAGE_KEY = 'x_unfollow_tracker_v1';
  let store = { accounts: {}, lastAccount: '' };
  let activeAccountKey = '';
  let diffMode = 'lost'; // 'lost' | 'gained'
  let currentDiffItems = [];
  let currentNotBackItems = [];

  const $ = (id) => document.getElementById(id);

  function fmtTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.add('hidden'), 2200);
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

  function getAccount() {
    if (!activeAccountKey || !store.accounts[activeAccountKey]) return null;
    return store.accounts[activeAccountKey];
  }

  function renderAccountSelect() {
    const sel = $('accountSelect');
    const keys = Object.keys(store.accounts || {});
    sel.innerHTML = '';
    if (!keys.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '暂无账号';
      sel.appendChild(opt);
      activeAccountKey = '';
      return;
    }
    if (!activeAccountKey || !store.accounts[activeAccountKey]) {
      activeAccountKey = store.accounts[store.lastAccount] ? store.lastAccount : keys[0];
    }
    for (const k of keys) {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = '@' + (store.accounts[k].handle || k);
      if (k === activeAccountKey) opt.selected = true;
      sel.appendChild(opt);
    }
    $('importHandle').value = store.accounts[activeAccountKey]?.handle || '';
  }

  function userProfileUrl(u) {
    if (u.userLink) return u.userLink;
    if (u.accountId && (!u.handle || u.handle.startsWith('id:'))) {
      return `https://x.com/intent/user?user_id=${encodeURIComponent(u.accountId)}`;
    }
    return `https://x.com/${encodeURIComponent(u.handle)}`;
  }

  function renderUserList(container, users, emptyHtml) {
    container.innerHTML = '';
    if (!users.length) {
      container.innerHTML = `<div class="empty">${emptyHtml}</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'user-row';

      const info = document.createElement('div');
      info.className = 'user-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'user-name';
      nameEl.textContent = u.name || u.handle;
      const handleEl = document.createElement('div');
      handleEl.className = 'user-handle';
      handleEl.textContent = u.handle.startsWith('id:') ? `用户ID ${u.accountId}` : `@${u.handle}`;
      info.appendChild(nameEl);
      info.appendChild(handleEl);

      const link = document.createElement('a');
      link.className = 'user-link';
      link.href = userProfileUrl(u);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = '查看主页';

      row.appendChild(info);
      row.appendChild(link);
      frag.appendChild(row);
    }
    container.appendChild(frag);
  }

  function snapKeyOfUser(u) {
    if (u.accountId && u.handle && u.handle.startsWith('id:')) return 'id:' + u.accountId;
    return (u.handle || '').toLowerCase();
  }

  function renderDiff() {
    const acct = getAccount();
    const oldSel = $('oldSnap');
    const newSel = $('newSnap');
    const warn = $('diffWarn');
    oldSel.innerHTML = '';
    newSel.innerHTML = '';
    warn.classList.add('hidden');

    const snaps = acct?.followersSnapshots || [];
    if (snaps.length < 2) {
      $('lostCount').textContent = '0';
      $('gainedCount').textContent = '0';
      currentDiffItems = [];
      renderUserList(
        $('diffList'),
        [],
        snaps.length === 0
          ? '还没有粉丝快照。<br>请打开你的 X 粉丝页（<code>x.com/你的用户名/followers</code>），慢慢往下滚到底部，点击右下角「保存快照」。'
          : `目前已有 1 份粉丝快照（${snaps[0].count} 人）。<br>下次再保存 1 份新快照，这里就会自动对比出谁取关了你。`
      );
      return;
    }

    for (const s of snaps) {
      const label = `${fmtTime(s.createdAt)} (${s.count}人${s.source === 'archive' ? '·归档' : ''})`;
      const o1 = new Option(label, s.id);
      const o2 = new Option(label, s.id);
      oldSel.add(o1);
      newSel.add(o2);
    }
    if (!oldSel.dataset.picked || !snaps.some((s) => s.id === oldSel.dataset.picked)) {
      oldSel.value = snaps[1].id;
    } else {
      oldSel.value = oldSel.dataset.picked;
    }
    if (!newSel.dataset.picked || !snaps.some((s) => s.id === newSel.dataset.picked)) {
      newSel.value = snaps[0].id;
    } else {
      newSel.value = newSel.dataset.picked;
    }

    computeAndDrawDiff();
  }

  function computeAndDrawDiff() {
    const acct = getAccount();
    const snaps = acct?.followersSnapshots || [];
    const oldSnap = snaps.find((s) => s.id === $('oldSnap').value);
    const newSnap = snaps.find((s) => s.id === $('newSnap').value);
    const warn = $('diffWarn');
    warn.classList.add('hidden');

    if (!oldSnap || !newSnap) return;

    const oldArchive = oldSnap.source === 'archive';
    const newArchive = newSnap.source === 'archive';
    if (oldArchive !== newArchive) {
      warn.textContent = '提示：官方归档（按用户ID）与页面滚动快照（按@用户名）格式不同，请用同类型快照互相对比。';
      warn.classList.remove('hidden');
    } else if (newSnap.count < oldSnap.count * 0.85 && oldSnap.count - newSnap.count >= 5) {
      warn.textContent = `提示：新快照（${newSnap.count} 人）明显少于旧快照（${oldSnap.count} 人）。如果你刚才没有把粉丝页滚到最底部，没加载到的粉丝会被误算进“已取关”。`;
      warn.classList.remove('hidden');
    }

    const oldMap = new Map(oldSnap.users.map((u) => [snapKeyOfUser(u), u]));
    const newMap = new Map(newSnap.users.map((u) => [snapKeyOfUser(u), u]));

    const lost = [];
    const gained = [];
    for (const [k, u] of oldMap.entries()) {
      if (!newMap.has(k)) lost.push(u);
    }
    for (const [k, u] of newMap.entries()) {
      if (!oldMap.has(k)) gained.push(u);
    }

    $('lostCount').textContent = String(lost.length);
    $('gainedCount').textContent = String(gained.length);

    const q = $('diffSearch').value.trim().toLowerCase();
    const raw = diffMode === 'lost' ? lost : gained;
    currentDiffItems = raw.filter(
      (u) => !q || (u.name || '').toLowerCase().includes(q) || (u.handle || '').toLowerCase().includes(q)
    );

    renderUserList(
      $('diffList'),
      currentDiffItems,
      diffMode === 'lost' ? '这两次快照之间没有人取关你 🎉' : '这两次快照之间没有新增粉丝'
    );
  }

  function renderNotBack() {
    const acct = getAccount();
    const snaps = acct?.followingSnapshots || [];
    const meta = $('notBackMeta');
    if (!snaps.length) {
      meta.textContent = '尚未保存「正在关注」名单';
      currentNotBackItems = [];
      renderUserList(
        $('notBackList'),
        [],
        '打开你的「正在关注」页（<code>x.com/你的用户名/following</code>），慢慢滚到底部并点击右下角「保存快照」，即可查看未回关名单。'
      );
      return;
    }
    const latest = snaps[0];
    const notBack = latest.users.filter((u) => !u.followsYou);
    meta.textContent = `最新快照：${fmtTime(latest.createdAt)} · 共记录 ${latest.count} 个关注，其中 ${notBack.length} 人未回关`;

    const q = $('notBackSearch').value.trim().toLowerCase();
    currentNotBackItems = notBack.filter(
      (u) => !q || (u.name || '').toLowerCase().includes(q) || (u.handle || '').toLowerCase().includes(q)
    );
    renderUserList($('notBackList'), currentNotBackItems, '你关注的人全都回关你了 🎉');
  }

  function renderManage() {
    const acct = getAccount();
    const list = $('snapList');
    list.innerHTML = '';
    if (!acct) {
      list.innerHTML = '<div class="empty">暂无已保存的快照</div>';
      return;
    }
    const items = [
      ...(acct.followersSnapshots || []).map((s) => ({ ...s, _type: 'followers' })),
      ...(acct.followingSnapshots || []).map((s) => ({ ...s, _type: 'following' }))
    ].sort((a, b) => b.createdAt - a.createdAt);

    if (!items.length) {
      list.innerHTML = '<div class="empty">暂无已保存的快照</div>';
      return;
    }

    for (const s of items) {
      const div = document.createElement('div');
      div.className = 'snap-item';
      const label = s._type === 'followers'
        ? (s.source === 'archive' ? '粉丝归档' : '粉丝快照')
        : '关注名单';
      div.innerHTML = `<div><b>${label} · ${s.count} 人</b><small>${fmtTime(s.createdAt)}</small></div>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-danger';
      btn.textContent = '删除';
      btn.addEventListener('click', async () => {
        if (s._type === 'followers') {
          acct.followersSnapshots = acct.followersSnapshots.filter((x) => x.id !== s.id);
        } else {
          acct.followingSnapshots = acct.followingSnapshots.filter((x) => x.id !== s.id);
        }
        await writeStore(store);
        refreshAll();
        showToast('已删除快照');
      });
      div.appendChild(btn);
      list.appendChild(div);
    }
  }

  function refreshAll() {
    renderAccountSelect();
    renderDiff();
    renderNotBack();
    renderManage();
  }

  function parseOfficialArchiveJs(text) {
    const idx = text.indexOf('=');
    if (idx === -1) throw new Error('未识别到官方归档格式');
    const jsonPart = text.slice(idx + 1).trim().replace(/;$/, '');
    const arr = JSON.parse(jsonPart);
    if (!Array.isArray(arr)) throw new Error('归档数组格式错误');
    const users = [];
    for (const item of arr) {
      const entry = item.follower || item.following;
      if (!entry || !entry.accountId) continue;
      users.push({
        accountId: String(entry.accountId),
        handle: 'id:' + String(entry.accountId),
        name: '用户 ' + String(entry.accountId),
        userLink: entry.userLink || `https://x.com/intent/user?user_id=${entry.accountId}`,
        followsYou: Boolean(item.follower)
      });
    }
    const isFollowing = arr.some((x) => Boolean(x.following));
    return { mode: isFollowing ? 'following' : 'followers', users };
  }

  async function handleImportFile(file) {
    const msgEl = $('importMsg');
    msgEl.classList.add('hidden');
    try {
      const raw = await file.text();
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || !parsed.accounts) {
          throw new Error('JSON 备份文件格式不正确');
        }
        store = parsed;
        await writeStore(store);
        refreshAll();
        msgEl.textContent = '已恢复本地 JSON 备份！';
        msgEl.classList.remove('hidden');
        return;
      }

      const handleInput = $('importHandle').value.trim().replace(/^@/, '') || (getAccount()?.handle) || 'my_x_account';
      const key = handleInput.toLowerCase();
      const { mode, users } = parseOfficialArchiveJs(raw);
      if (!users.length) throw new Error('归档里没有解析出用户记录');

      if (!store.accounts[key]) {
        store.accounts[key] = { handle: handleInput, followersSnapshots: [], followingSnapshots: [] };
      }
      const snap = {
        id: 'arch_' + Date.now().toString(36),
        createdAt: Date.now(),
        source: 'archive',
        count: users.length,
        users
      };
      if (mode === 'followers') {
        store.accounts[key].followersSnapshots.unshift(snap);
      } else {
        store.accounts[key].followingSnapshots.unshift(snap);
      }
      store.lastAccount = key;
      activeAccountKey = key;
      await writeStore(store);
      refreshAll();
      msgEl.textContent = `已导入官方归档（@${handleInput} · ${users.length} 人）`;
      msgEl.classList.remove('hidden');
    } catch (err) {
      msgEl.textContent = '导入失败：' + (err.message || String(err));
      msgEl.classList.remove('hidden');
    }
  }

  function exportBackup() {
    const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `x-unfollow-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已导出本地备份');
  }

  async function copyUsers(list) {
    if (!list.length) return showToast('当前名单为空');
    const text = list
      .map((u) => (u.handle.startsWith('id:') ? `${u.name}  ${userProfileUrl(u)}` : `${u.name} (@${u.handle})  https://x.com/${u.handle}`))
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制 ${list.length} 条记录`);
    } catch {
      showToast('复制失败，请手动查看');
    }
  }

  // Wire events
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $('panel-' + btn.dataset.tab).classList.add('active');
    });
  });

  $('accountSelect').addEventListener('change', async (e) => {
    activeAccountKey = e.target.value;
    store.lastAccount = activeAccountKey;
    await writeStore(store);
    $('oldSnap').dataset.picked = '';
    $('newSnap').dataset.picked = '';
    refreshAll();
  });

  $('oldSnap').addEventListener('change', (e) => {
    e.target.dataset.picked = e.target.value;
    computeAndDrawDiff();
  });
  $('newSnap').addEventListener('change', (e) => {
    e.target.dataset.picked = e.target.value;
    computeAndDrawDiff();
  });

  $('showLost').addEventListener('click', () => {
    diffMode = 'lost';
    $('showLost').classList.add('active');
    $('showGained').classList.remove('active');
    computeAndDrawDiff();
  });
  $('showGained').addEventListener('click', () => {
    diffMode = 'gained';
    $('showGained').classList.add('active');
    $('showLost').classList.remove('active');
    computeAndDrawDiff();
  });

  $('diffSearch').addEventListener('input', computeAndDrawDiff);
  $('notBackSearch').addEventListener('input', renderNotBack);
  $('copyDiff').addEventListener('click', () => copyUsers(currentDiffItems));
  $('copyNotBack').addEventListener('click', () => copyUsers(currentNotBackItems));

  $('btnImportFile').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) handleImportFile(f);
  });
  $('btnExportJson').addEventListener('click', exportBackup);

  // Init
  readStore().then((data) => {
    store = data;
    refreshAll();
  });
})();
