const state = {
  accounts: [],
  sources: [],
  destinations: [],
  posts: [],
  postsTotal: 0,
  postsPage: 1,
  postsPageSize: 25,
  selectedPostIds: new Set(),
  queueStatusFilter: 'queued',
  queueJobs: [],
  settings: {},
  rules: [],
};

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Lỗi HTTP ${res.status}`);
  }
  return data;
}

function toast(msg) {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusBadge(status) {
  const map = {
    logged_in: ['Đã đăng nhập', 'badge-success'],
    not_logged_in: ['Chưa đăng nhập', 'badge-warn'],
    checkpoint: ['Cần xác minh', 'badge-danger'],
    pending: ['Chờ duyệt', 'badge-warn'],
    approved: ['Đã duyệt', 'badge-blue'],
    posted: ['Đã đăng', 'badge-success'],
    queued: ['Đang chờ', 'badge-muted'],
    running: ['Đang đăng', 'badge-warn'],
    success: ['Thành công', 'badge-success'],
    failed: ['Lỗi', 'badge-danger'],
    paused_checkpoint: ['Tạm dừng (Checkpoint)', 'badge-danger'],
  };
  const [label, cls] = map[status] || [status, 'badge-muted'];
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}

// Tabs
function switchTab(tabName) {
  if (tabName !== 'posts' && state.selectedPostIds.size > 0) {
    clearBulkSelection();
  }
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  if (tabName === 'queue') {
    loadQueueJobs();
  }
  if (tabName === 'videos') {
    loadVideos();
  }
}
window.switchTab = switchTab;

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

window.openTodayScrapedPosts = () => {
  clearBulkSelection();
  switchTab('posts');
  document
    .querySelectorAll('#posts-quick-pills .pill-btn')
    .forEach((b) => b.classList.toggle('active', b.dataset.savedMode === 'today'));
  document.getElementById('posts-saved-filter').value = 'today';
  loadPosts(true);
};

// Modal & Lightbox
const modalBackdrop = document.getElementById('modal-backdrop');
document.getElementById('modal-close').onclick = () =>
  modalBackdrop.classList.add('hidden');
modalBackdrop.onclick = (e) => {
  if (e.target === modalBackdrop) modalBackdrop.classList.add('hidden');
};

function openModal(title, html) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = html;
  modalBackdrop.classList.remove('hidden');
}
function closeModal() {
  modalBackdrop.classList.add('hidden');
}

window.openImageLightbox = (src) => {
  openModal(
    'Xem ảnh',
    `<div style="text-align:center;"><img src="${esc(src)}" style="max-width:100%; max-height:72vh; border-radius:12px;" /></div>`
  );
};

let lastSchedulerBusy = false;
let lastActiveTaskCount = 0;

function renderActiveTasksHtml(sched) {
  const running = sched?.tasks?.running || [];
  const queued = sched?.tasks?.queued || [];
  const paused = sched?.tasks?.paused || [];
  const pausedAuth = sched?.tasks?.pausedAuth || [];
  if (
    running.length === 0 &&
    queued.length === 0 &&
    paused.length === 0 &&
    pausedAuth.length === 0
  ) {
    return '';
  }
  const rows = [
    ...pausedAuth.map(
      (t) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; margin-bottom:6px; background:#fef2f2; border:1px solid #fecaca; border-radius:8px; flex-wrap:wrap;">
        <span style="color:#991b1b;">🔐 <strong>#${t.id}</strong> · ${esc(t.label)} — ${esc(t.error || 'Cần xác minh Facebook')}</span>
        <div class="btn-row">
          ${t.accountId ? `<button type="button" class="btn btn-sm btn-primary" onclick="openAccountLogin(${t.accountId})">🌐 Mở Chrome xác minh</button><button type="button" class="btn btn-sm btn-secondary" onclick="checkAccount(${t.accountId})">🔍 Kiểm tra phiên</button>` : ''}
          <button type="button" class="btn btn-sm btn-secondary" onclick="resumeSingleTask(${t.id})">▶ Tiếp tục</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="stopSingleTask(${t.id})">✕ Hủy</button>
        </div>
      </div>`
    ),
    ...running.map(
      (t) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; flex-wrap:wrap;">
        <span>🟢 <strong>#${t.id}</strong> · ${esc(t.progress || t.label)}</span>
        <div class="btn-row">
          <button type="button" class="btn btn-sm btn-secondary" onclick="pauseSingleTask(${t.id})">⏸️ Tạm dừng</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="stopSingleTask(${t.id})">⏹️ Hủy</button>
        </div>
      </div>`
    ),
    ...queued.map(
      (t) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; flex-wrap:wrap;">
        <span class="muted">⏳ <strong>#${t.id}</strong> · ${esc(t.label)} (Chờ lượt)</span>
        <button type="button" class="btn btn-sm btn-ghost" onclick="stopSingleTask(${t.id})">✕ Hủy</button>
      </div>`
    ),
    ...paused.map(
      (t) => `<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:4px 0; flex-wrap:wrap;">
        <span style="color:#92400e;">⏸️ <strong>#${t.id}</strong> · ${esc(t.label)} (Đang tạm dừng)</span>
        <div class="btn-row">
          <button type="button" class="btn btn-sm btn-primary" onclick="resumeSingleTask(${t.id})">▶ Tiếp tục</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="stopSingleTask(${t.id})">✕ Hủy</button>
        </div>
      </div>`
    ),
  ];
  const totalActive = running.length + queued.length + paused.length + pausedAuth.length;
  const stopAllBtn =
    totalActive > 1
      ? `<button type="button" class="btn btn-sm btn-danger" onclick="api('/api/publish/stop',{method:'POST'}).then(()=>refreshStatus())">⏹️ Hủy tất cả</button>`
      : '';
  return `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
    <strong>⚙️ Đang chạy (${running.length}) · Chờ (${queued.length})${paused.length ? ` · Tạm dừng (${paused.length})` : ''}${pausedAuth.length ? ` · Chờ xác minh (${pausedAuth.length})` : ''}</strong>
    ${stopAllBtn}
  </div>${rows.join('')}`;
}

window.pauseSingleTask = async (taskId) => {
  await api(`/api/tasks/${taskId}/pause`, { method: 'POST' });
  refreshStatus();
  toast(`Đã gửi lệnh tạm dừng thông minh tác vụ #${taskId}.`);
};

window.resumeSingleTask = async (taskId) => {
  try {
    await api(`/api/tasks/${taskId}/resume`, { method: 'POST' });
    refreshStatus();
    toast(`Đã tiếp tục tác vụ #${taskId}.`);
  } catch (e) {
    toast(e.message);
  }
};

window.stopSingleTask = async (taskId) => {
  await api(`/api/tasks/${taskId}/stop`, { method: 'POST' });
  refreshStatus();
  toast(`Đã gửi lệnh dừng tác vụ #${taskId}.`);
};

// Refresh Status & Logs
async function refreshStatus() {
  try {
    const data = await api('/api/status');
    if (data.runtime) {
      state.platform = data.runtime.platform || '';
      const rootEl = document.getElementById('app-root-dir');
      if (rootEl && data.runtime.rootDir) rootEl.textContent = data.runtime.rootDir;
      const hintEl = document.getElementById('app-launch-hint');
      if (hintEl && data.runtime.platform === 'darwin') {
        hintEl.textContent =
          'Trên macOS: Mở bằng Mo_Tool_Mac.command. Tắt tool bằng nút "Tắt tool" hoặc Tat_Tool_Mac.command.';
      }
    }
    const s = data.stats;
    document.getElementById('kpi-total-posts').textContent = s.totalPosts;
    document.getElementById('kpi-today-posts').textContent = `+${s.todayPosts || 0} hôm nay`;
    document.getElementById('kpi-saved-posts').textContent = s.savedPosts || 0;
    const pct = s.totalPosts > 0 ? Math.round(((s.savedPosts || 0) / s.totalPosts) * 100) : 0;
    document.getElementById('kpi-saved-pct').textContent = `${pct}% tổng bài`;
    document.getElementById('kpi-success-jobs').textContent = s.successJobs;
    document.getElementById('kpi-queued-jobs').textContent = `${s.queuedJobs} đang chờ`;
    document.getElementById('kpi-ready-accounts').textContent = `${s.readyAccounts} / ${s.totalAccounts}`;
    const needLogin = Math.max(0, (s.totalAccounts || 0) - (s.readyAccounts || 0));
    document.getElementById('kpi-need-login').textContent = `${needLogin} cần đăng nhập`;

    const pillAll = document.getElementById('pill-all-posts');
    const pillSaved = document.getElementById('pill-saved-posts');
    const pillToday = document.getElementById('pill-today-posts');
    if (pillAll) pillAll.textContent = `Tất cả (${s.totalPosts})`;
    if (pillSaved) pillSaved.textContent = `Kho bài (${s.savedPosts || 0})`;
    if (pillToday) pillToday.textContent = `📅 Đã quét hôm nay (${s.todayPosts || 0})`;

    document.getElementById('auto-mode-toggle').checked =
      data.settings.auto_mode_enabled === '1';

    const pill = document.getElementById('scheduler-pill');
    const banner = document.getElementById('active-task-banner');
    const pubBanner = document.getElementById('pub-live-status');
    const btnStop = document.getElementById('btn-pub-stop');
    const btnStart = document.getElementById('btn-pub-start');
    const btnDry = document.getElementById('btn-pub-dryrun');
    const navQueueBtn = document.getElementById('nav-btn-queue');
    if (navQueueBtn) {
      navQueueBtn.textContent =
        s.queuedJobs > 0 ? `Hàng đợi / Đăng lại (${s.queuedJobs})` : 'Hàng đợi / Đăng lại';
    }
    const navVideosBtn = document.getElementById('nav-btn-videos');
    if (navVideosBtn) {
      navVideosBtn.textContent =
        s.queuedVideos > 0 ? `🎬 Lịch Video (${s.queuedVideos})` : '🎬 Lịch Video (TT · FB · YT)';
    }
    const qpQueued = document.getElementById('qpill-queued');
    const qpSuccess = document.getElementById('qpill-success');
    const qpFailed = document.getElementById('qpill-failed');
    if (qpQueued) qpQueued.textContent = `⏳ Đang chờ (${s.queuedJobs || 0})`;
    if (qpSuccess) qpSuccess.textContent = `✅ Đã đăng / Đăng lại (${s.successJobs || 0})`;
    if (qpFailed) qpFailed.textContent = `❌ Lỗi / Checkpoint (${s.failedJobs || 0})`;

    const qBanner = document.getElementById('queue-live-status');
    const tasksPanel = document.getElementById('tasks-live-panel');
    const btnQStop = document.getElementById('btn-queue-stop');
    const tasksHtml = renderActiveTasksHtml(data.scheduler);
    const activeCount =
      (data.scheduler.runningCount || 0) + (data.scheduler.queuedCount || 0);

    if (data.scheduler.busy || tasksHtml) {
      const taskText = `⏳ ${data.scheduler.currentTask || 'Đang xử lý...'}`;
      pill.className = data.scheduler.busy ? 'pill pill-busy' : 'pill pill-ready';
      pill.textContent = data.scheduler.busy
        ? activeCount > 1
          ? `● Đang chạy (${activeCount})`
          : '● Đang xử lý...'
        : '● Đang chạy';
      banner.textContent = taskText;
      banner.classList.toggle('hidden', !data.scheduler.busy);
      if (tasksPanel) {
        tasksPanel.innerHTML = tasksHtml;
        tasksPanel.classList.remove('hidden');
      }
      if (pubBanner) {
        pubBanner.innerHTML = tasksHtml || taskText;
        pubBanner.classList.remove('hidden');
      }
      if (qBanner) {
        qBanner.innerHTML = tasksHtml || taskText;
        qBanner.classList.remove('hidden');
      }
      if (btnStop) btnStop.classList.toggle('hidden', !data.scheduler.busy);
      if (btnQStop) btnQStop.classList.toggle('hidden', !data.scheduler.busy);
    } else {
      pill.className = 'pill pill-ready';
      pill.textContent = '● Đang chạy';
      banner.classList.add('hidden');
      if (tasksPanel) tasksPanel.classList.add('hidden');
      if (pubBanner) pubBanner.classList.add('hidden');
      if (qBanner) qBanner.classList.add('hidden');
      if (btnStop) btnStop.classList.add('hidden');
      if (btnQStop) btnQStop.classList.add('hidden');
    }
    if ((lastSchedulerBusy && !data.scheduler.busy) || activeCount < lastActiveTaskCount) {
      loadQueueJobs();
      loadPosts(false);
      if (document.getElementById('tab-videos')?.classList.contains('active')) {
        loadVideos();
      }
    }
    lastSchedulerBusy = Boolean(data.scheduler.busy);
    lastActiveTaskCount = activeCount;
  } catch {
    const pill = document.getElementById('scheduler-pill');
    if (pill) {
      pill.className = 'pill badge-danger';
      pill.textContent = '● Server đã tắt';
    }
  }
}

async function refreshLogs() {
  try {
    const logs = await api('/api/logs?limit=80');
    const html = logs
      .map((l) => {
        const cls = l.level === 'error' ? 'log-error' : l.level === 'warn' ? 'log-warn' : '';
        const dotColor = l.level === 'error' ? '#dc2626' : l.level === 'warn' ? '#d97706' : '#2563eb';
        const time = new Date(l.created_at).toLocaleTimeString('vi-VN');
        return `<div class="log-line ${cls}"><span style="color:${dotColor};">●</span><span class="muted">[${time}]</span><strong>[${esc(l.category)}]</strong><span>${esc(l.message)}</span></div>`;
      })
      .join('');
    document.getElementById('logs-container').innerHTML = html;
    const pubLogs = document.getElementById('pub-logs-container');
    if (pubLogs) pubLogs.innerHTML = html;
  } catch {
    // ignore
  }
}

// Accounts
async function loadAccounts() {
  state.accounts = await api('/api/accounts');
  const el = document.getElementById('accounts-list');
  if (state.accounts.length === 0) {
    el.innerHTML = '<div class="card"><p class="muted">Chưa có tài khoản Chrome nào. Hãy bấm "+ Thêm tài khoản" hoặc "📥 Lấy từ Chrome trên máy".</p></div>';
    return;
  }
  el.innerHTML = state.accounts
    .map(
      (a) => `
      <div class="card">
        <div class="item-row" style="padding:0; border:none;">
          <div style="display:flex; align-items:center; gap:14px;">
            <div class="kpi-icon kpi-icon-blue">👤</div>
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong>Profile #${a.id} · ${esc(a.name)}</strong> ${statusBadge(a.status)}
                ${Array.isArray(a.scanned_groups) && a.scanned_groups.length > 0 ? `<span class="pill badge-blue">👥 ${a.scanned_groups.length} nhóm</span>` : ''}
              </div>
              <div class="muted" style="font-size:12px; margin-top:4px;">Vai trò: ${esc(a.role)} · ${esc(a.profile_dir)}</div>
            </div>
          </div>
          <div class="btn-row">
            <button class="btn btn-sm btn-primary" onclick="openAccountLogin(${a.id})">🌐 Mở Chrome đăng nhập</button>
            <button class="btn btn-sm btn-secondary" onclick="openImportCookiesModal(${a.id})">🍪 Nhập Cookie</button>
            <button class="btn btn-sm btn-secondary" onclick="scanAccountGroups(${a.id})">👥 Quét nhóm</button>
            <button class="btn btn-sm btn-secondary" onclick="checkAccount(${a.id})">🔍 Kiểm tra phiên</button>
            <button class="btn btn-sm btn-danger" onclick="deleteAccount(${a.id})">Xóa</button>
          </div>
        </div>
      </div>`
    )
    .join('');
}

window.openAccountLogin = async (id) => {
  try {
    await api(`/api/accounts/${id}/open-login`, { method: 'POST' });
    toast('Đã mở Chrome. Hãy đăng nhập Facebook trên cửa sổ đó!');
  } catch (e) {
    toast(e.message);
  }
};

window.scanAccountGroups = async (id) => {
  try {
    toast('Đang mở Chrome quét toàn bộ nhóm & số thành viên...');
    const res = await api(`/api/accounts/${id}/fetch-groups`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'scan' }),
    });
    await loadAccounts();
    renderPublishGroupsChecklist();
    toast(`Đã quét ${res.total || (res.groups || []).length} nhóm!`);
  } catch (e) {
    toast(e.message);
  }
};

window.checkAccount = async (id) => {
  try {
    toast('Đang kiểm tra phiên đăng nhập...');
    await api(`/api/accounts/${id}/check`, { method: 'POST' });
    await loadAccounts();
    refreshStatus();
    toast('Đã cập nhật trạng thái tài khoản.');
  } catch (e) {
    toast(e.message);
  }
};

window.deleteAccount = async (id) => {
  if (!confirm('Xóa tài khoản Chrome này?')) return;
  await api(`/api/accounts/${id}`, { method: 'DELETE' });
  await loadAccounts();
  await loadSourcesAndDests();
};

window.openImportCookiesModal = (id) => {
  openModal(
    'Nhập Cookie vào Profile Chrome',
    `<form id="form-import-cookies">
      <div class="form-group">
        <label>Chọn file cookie (.json / .txt) — tùy chọn</label>
        <input class="input" type="file" id="cookie-file-input" accept=".json,.txt" />
      </div>
      <div class="form-group">
        <label>Hoặc dán nội dung Cookie (JSON hoặc c_user=...; xs=...)</label>
        <textarea class="textarea" id="cookie-text-input" rows="7" required placeholder="Dán JSON cookie (EditThisCookie / Cookie-Editor) hoặc chuỗi c_user=...; xs=..."></textarea>
      </div>
      <div class="form-group">
        <label class="switch-label">
          <input type="checkbox" id="cookie-fb-only" checked />
          <span>Chỉ nhập cookie Facebook (khuyên dùng)</span>
        </label>
      </div>
      <button class="btn btn-primary" type="submit">🍪 Nhập & Kiểm tra đăng nhập</button>
    </form>`
  );

  document.getElementById('cookie-file-input').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    document.getElementById('cookie-text-input').value = await file.text();
  };

  document.getElementById('form-import-cookies').onsubmit = async (e) => {
    e.preventDefault();
    const cookies = document.getElementById('cookie-text-input').value.trim();
    const facebookOnly = document.getElementById('cookie-fb-only').checked;
    try {
      toast('Đang nhập cookie vào Chrome và kiểm tra...');
      const r = await api(`/api/accounts/${id}/import-cookies`, {
        method: 'POST',
        body: JSON.stringify({ cookies, facebookOnly }),
      });
      closeModal();
      await loadAccounts();
      refreshStatus();
      toast(`Đã nhập ${r.importedCount}/${r.totalParsed} cookie. Trạng thái: ${r.status}`);
    } catch (err) {
      toast(err.message);
    }
  };
};

document.getElementById('btn-import-chrome-profile').onclick = async () => {
  try {
    const res = await api('/api/chrome-profiles');
    const profiles = res.profiles || [];
    if (profiles.length === 0) {
      return toast('Không tìm thấy profile Chrome nào trên máy.');
    }
    const opts = profiles
      .map(
        (p) =>
          `<option value="${esc(p.dir)}">${esc(p.dir)} — ${esc(p.name)}${p.gaia_name ? ` (${esc(p.gaia_name)})` : ''}</option>`
      )
      .join('');
    openModal(
      'Lấy Profile Chrome có sẵn trên máy',
      `<form id="form-import-chrome">
        <div class="form-group">
          <label>Chọn Profile Chrome</label>
          <select class="select" name="profile_folder" required>${opts}</select>
        </div>
        <div class="form-group">
          <label>Tên gợi nhớ trong tool (tùy chọn)</label>
          <input class="input" name="name" placeholder="Để trống sẽ tự lấy tên của Chrome" />
        </div>
        <button class="btn btn-primary" type="submit">📥 Sao chép vào tool</button>
      </form>`
    );
    document.getElementById('form-import-chrome').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        toast('Đang sao chép dữ liệu profile Chrome...');
        await api('/api/accounts/import-chrome-profile', {
          method: 'POST',
          body: JSON.stringify(Object.fromEntries(fd)),
        });
        closeModal();
        await loadAccounts();
        await loadSourcesAndDests();
        toast('Đã thêm profile Chrome thành công!');
      } catch (err) {
        toast(err.message);
      }
    };
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-add-account').onclick = () => {
  openModal(
    'Thêm tài khoản Chrome',
    `<form id="form-acc">
      <div class="form-group">
        <label>Tên gợi nhớ (VD: Nick phụ 1, Nick chính)</label>
        <input class="input" name="name" required />
      </div>
      <div class="form-group">
        <label>Vai trò</label>
        <select class="select" name="role">
          <option value="both">Cả đọc nguồn & đăng bài</option>
          <option value="reader">Chỉ đọc bài nguồn</option>
          <option value="poster">Chỉ đăng bài</option>
        </select>
      </div>
      <button class="btn btn-primary" type="submit">Tạo tài khoản</button>
    </form>`
  );
  document.getElementById('form-acc').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(fd)),
    });
    closeModal();
    await loadAccounts();
    toast('Đã thêm tài khoản Chrome.');
  };
};

// Sources & Destinations
async function loadSourcesAndDests() {
  const [sources, dests] = await Promise.all([
    api('/api/sources'),
    api('/api/destinations'),
  ]);
  state.sources = sources;
  state.destinations = dests;

  const sPill = document.getElementById('sources-count-pill');
  const dPill = document.getElementById('dests-count-pill');
  if (sPill) sPill.textContent = `${sources.length} NGUỒN`;
  if (dPill) dPill.textContent = `${dests.length} ĐÍCH`;

  const sEl = document.getElementById('sources-list');
  sEl.innerHTML = sources.length
    ? sources
        .map((s) => {
          const modeLabel =
            s.scan_mode === 'today'
              ? 'Hôm nay'
              : s.scan_mode === 'date_range'
              ? `Từ ${s.scan_date_from || '...'} đến ${s.scan_date_to || '...'}`
              : `${s.max_posts_per_scan} bài mới nhất`;
          return `
        <div class="item-row">
          <div>
            <strong>${esc(s.name)}</strong> <span class="pill badge-success">Đang sử dụng</span>
            <div class="muted" style="font-size:12px; margin-top:3px;">${esc(s.url)}</div>
            <div class="muted" style="font-size:12px;">Đọc bằng: ${esc(s.reader_account_name || 'Mặc định')} · Chế độ: ${esc(modeLabel)}</div>
          </div>
          <div class="btn-row">
            <button class="btn btn-sm btn-secondary" onclick="scanSource(${s.id})">Quét ngay</button>
            <button class="btn btn-sm btn-secondary" onclick="editSource(${s.id})">Sửa nguồn</button>
            <button class="btn btn-sm btn-danger" onclick="deleteSource(${s.id})">Xóa</button>
          </div>
        </div>`;
        })
        .join('')
    : '<p class="muted">Chưa có nguồn bài nào.</p>';

  const dEl = document.getElementById('destinations-list');
  dEl.innerHTML = dests.length
    ? dests
        .map(
          (d) => `
        <div class="item-row">
          <div>
            <strong>${esc(d.name)}</strong> <span class="pill badge-blue">${d.type === 'page' ? 'Fanpage' : 'Profile'} · Chrome #${d.account_id}</span>
            <div class="muted" style="font-size:12px; margin-top:3px;">Nick: ${esc(d.account_name || '?')} · Sửa: ${esc(d.rewrite_mode)} · Nghỉ ${d.cooldown_minutes}p${d.share_groups && d.share_groups.length ? ` · Chia sẻ chéo: <strong>${d.share_groups.length} nhóm</strong>` : ''}</div>
          </div>
          <div class="btn-row">
            <button class="btn btn-sm btn-secondary" onclick="editDest(${d.id})">Sửa đích đăng</button>
            <button class="btn btn-sm btn-danger" onclick="deleteDest(${d.id})">Xóa</button>
          </div>
        </div>`
        )
        .join('')
    : '<p class="muted">Chưa có đích đăng nào.</p>';

  if (typeof syncPublishTab === 'function') syncPublishTab();
}

window.scanSource = async (id) => {
  try {
    toast('Đang quét bài viết từ nguồn...');
    const r = await api(`/api/sources/${id}/scan`, { method: 'POST' });
    toast(
      `Quét xong: lấy ${r.inserted || 0} bài (${r.savedToVault || 0} bài mới vào Kho, bỏ qua trùng ${r.skipped || 0}).`
    );
    await loadPosts(true);
  } catch (e) {
    toast(e.message);
  }
};

window.deleteSource = async (id) => {
  await api(`/api/sources/${id}`, { method: 'DELETE' });
  await loadSourcesAndDests();
};

window.deleteDest = async (id) => {
  await api(`/api/destinations/${id}`, { method: 'DELETE' });
  await loadSourcesAndDests();
};

window.editSource = (id) => {
  const src = state.sources.find((s) => s.id === id);
  if (src) openSourceModal(src);
};

function openSourceModal(existing = null) {
  const accOpts = state.accounts
    .map(
      (a) =>
        `<option value="${a.id}" ${existing && existing.reader_account_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`
    )
    .join('');
  const mode = existing?.scan_mode || 'latest';
  openModal(
    existing ? 'Sửa nguồn bài' : 'Thêm nguồn bài (Facebook chính)',
    `<form id="form-src">
      <div class="form-group"><label>Tên nguồn</label><input class="input" name="name" required value="${esc(existing?.name || '')}" placeholder="VD: Facebook Chính" /></div>
      <div class="form-group"><label>URL Facebook cần cào</label><input class="input" name="url" required value="${esc(existing?.url || '')}" placeholder="https://www.facebook.com/..." /></div>
      <div class="form-row">
        <div class="form-group"><label>Tài khoản Chrome đọc</label><select class="select" name="reader_account_id"><option value="">-- Tự động chọn --</option>${accOpts}</select></div>
        <div class="form-group"><label>Số bài tối đa / lần</label><input class="input" type="number" name="max_posts_per_scan" value="${existing?.max_posts_per_scan || 15}" min="1" max="100" /></div>
      </div>
      <div class="form-group"><label>Chế độ quét theo thời gian</label>
        <select class="select" name="scan_mode" id="src-scan-mode">
          <option value="latest" ${mode === 'latest' ? 'selected' : ''}>Quét N bài mới nhất</option>
          <option value="today" ${mode === 'today' ? 'selected' : ''}>Chỉ quét bài hôm nay</option>
          <option value="date_range" ${mode === 'date_range' ? 'selected' : ''}>Quét trong khoảng thời gian</option>
        </select>
      </div>
      <div id="src-date-range-row" class="form-row ${mode === 'date_range' ? '' : 'hidden'}">
        <div class="form-group"><label>Từ ngày</label><input class="input" type="date" name="scan_date_from" value="${esc(existing?.scan_date_from || '')}" /></div>
        <div class="form-group"><label>Đến ngày</label><input class="input" type="date" name="scan_date_to" value="${esc(existing?.scan_date_to || '')}" /></div>
      </div>
      <button class="btn btn-primary" type="submit">${existing ? '💾 Lưu thay đổi' : 'Lưu nguồn'}</button>
    </form>`
  );
  document.getElementById('src-scan-mode').onchange = (e) => {
    document
      .getElementById('src-date-range-row')
      .classList.toggle('hidden', e.target.value !== 'date_range');
  };
  document.getElementById('form-src').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd);
    if (existing) {
      await api(`/api/sources/${existing.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      toast('Đã cập nhật nguồn bài.');
    } else {
      await api('/api/sources', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast('Đã thêm nguồn bài.');
    }
    closeModal();
    await loadSourcesAndDests();
  };
}

document.getElementById('btn-add-source').onclick = () => openSourceModal(null);

window.editDest = (id) => {
  const dest = state.destinations.find((d) => d.id === id);
  if (dest) openDestinationModal(dest);
};

function openDestinationModal(existingDest = null) {
  if (state.accounts.length === 0) {
    toast('Hãy thêm ít nhất 1 tài khoản Chrome trước!');
    return;
  }
  const accOpts = state.accounts
    .map(
      (a) =>
        `<option value="${a.id}" ${existingDest && existingDest.account_id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`
    )
    .join('');
  const groupsText = (existingDest?.share_groups || []).join('\n');

  openModal(
    existingDest ? 'Sửa đích đăng' : 'Thêm đích đăng (Nick phụ / Fanpage)',
    `<form id="form-dest">
      <div class="form-group"><label>Tên đích đăng</label><input class="input" name="name" required value="${esc(existingDest?.name || '')}" placeholder="VD: Page Tin Tức" /></div>
      <div class="form-row">
        <div class="form-group"><label>Loại</label>
          <select class="select" name="type">
            <option value="profile" ${existingDest?.type === 'profile' ? 'selected' : ''}>Trang cá nhân (Profile phụ)</option>
            <option value="page" ${existingDest?.type === 'page' ? 'selected' : ''}>Fanpage</option>
          </select>
        </div>
        <div class="form-group"><label>Tài khoản Chrome đăng bài</label><select class="select" name="account_id" id="dest-account-select" required>${accOpts}</select></div>
      </div>
      <div class="form-group"><label>URL đích (để trống nếu đăng lên tường của nick)</label><input class="input" name="url" value="${esc(existingDest?.url || '')}" placeholder="https://www.facebook.com/..." /></div>
      <div class="form-row">
        <div class="form-group"><label>Chế độ sửa nội dung</label>
          <select class="select" name="rewrite_mode">
            <option value="rule" ${existingDest?.rewrite_mode === 'rule' ? 'selected' : ''}>Sửa nhẹ theo quy tắc + Footer</option>
            <option value="ai" ${existingDest?.rewrite_mode === 'ai' ? 'selected' : ''}>AI viết lại nhẹ + Footer</option>
            <option value="none" ${existingDest?.rewrite_mode === 'none' ? 'selected' : ''}>Giữ nguyên</option>
          </select>
        </div>
        <div class="form-group"><label>Thời gian nghỉ giữa 2 bài (phút)</label><input class="input" type="number" name="cooldown_minutes" value="${existingDest?.cooldown_minutes || 15}" min="1" /></div>
      </div>
      <div class="form-group"><label>Footer riêng cho đích này (tùy chọn)</label><input class="input" name="footer_text" value="${esc(existingDest?.footer_text || '')}" placeholder="VD: Theo dõi Page để xem thêm!" /></div>
      <div class="form-group">
        <label>Chia sẻ lên nhóm khi đăng (mỗi dòng 1 tên nhóm)</label>
        <textarea class="textarea" name="share_groups_text" rows="3" placeholder="Mỗi dòng 1 tên nhóm...">${esc(groupsText)}</textarea>
      </div>
      <button class="btn btn-primary" type="submit">${existingDest ? '💾 Lưu thay đổi' : 'Lưu đích đăng'}</button>
    </form>`
  );

  document.getElementById('form-dest').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd);
    payload.share_groups = (payload.share_groups_text || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    delete payload.share_groups_text;

    if (existingDest) {
      await api(`/api/destinations/${existingDest.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      toast('Đã cập nhật đích đăng.');
    } else {
      await api('/api/destinations', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      toast('Đã thêm đích đăng.');
    }
    closeModal();
    await loadSourcesAndDests();
  };
}

document.getElementById('btn-add-dest').onclick = () => openDestinationModal(null);

// Posts & Kho bài (Compact 3-column layout)
function applyToolbarPinState() {
  const pref = localStorage.getItem('fb_toolbar_pin');
  const isSmallScreen = window.innerWidth <= 1440 || window.innerHeight <= 820;
  const shouldPin = pref ? pref === 'pinned' : !isSmallScreen;

  const postsBar = document.getElementById('posts-sticky-toolbar');
  if (postsBar) {
    const hasSel = state.selectedPostIds.size > 0;
    postsBar.classList.toggle('unpinned', !shouldPin && !hasSel);
  }
  const queueBar = document.getElementById('queue-sticky-toolbar');
  if (queueBar) {
    queueBar.classList.toggle('unpinned', !shouldPin);
  }
  const pinBtn = document.getElementById('btn-toggle-toolbar-pin');
  if (pinBtn) {
    pinBtn.classList.toggle('pinned', shouldPin);
    pinBtn.textContent = shouldPin ? '📌 Đang ghim' : '📌 Ghim';
  }
}

function updateBulkSelectedCount() {
  const count = state.selectedPostIds.size;
  const group = document.getElementById('bulk-actions-group');
  if (group) group.classList.toggle('hidden', count === 0);
  const postsBar = document.getElementById('posts-sticky-toolbar');
  if (postsBar) postsBar.classList.toggle('has-selection', count > 0);
  const el = document.getElementById('bulk-selected-count');
  if (el) el.textContent = `Đã chọn: ${count}`;
  const deselectBtn = document.getElementById('btn-bulk-deselect');
  if (deselectBtn) deselectBtn.classList.toggle('hidden', count === 0);
  const selectAllCb = document.getElementById('bulk-select-all');
  if (selectAllCb) {
    selectAllCb.checked =
      state.posts.length > 0 &&
      state.posts.every((p) => state.selectedPostIds.has(p.id));
  }
  applyToolbarPinState();
}

function clearBulkSelection() {
  state.selectedPostIds.clear();
  const selectAllCb = document.getElementById('bulk-select-all');
  if (selectAllCb) selectAllCb.checked = false;
  document.querySelectorAll('.post-select-cb').forEach((cb) => {
    cb.checked = false;
  });
  updateBulkSelectedCount();
}

async function loadPosts(resetPage = false) {
  if (resetPage) state.postsPage = 1;
  const filter = document.getElementById('posts-filter').value;
  const savedVal = document.getElementById('posts-saved-filter')?.value || 'all';
  const area = document.getElementById('posts-area-filter')?.value || 'all';
  const search = document.getElementById('posts-search')?.value || '';
  const todayParam = savedVal === 'today' ? '1' : '0';
  const saved = savedVal === 'today' ? 'all' : savedVal;
  const offset = (state.postsPage - 1) * state.postsPageSize;

  const data = await api(
    `/api/posts?paged=1&status=${encodeURIComponent(filter)}&saved=${encodeURIComponent(
      saved
    )}&area=${encodeURIComponent(area)}&today=${todayParam}&search=${encodeURIComponent(
      search
    )}&limit=${state.postsPageSize}&offset=${offset}`
  );
  state.posts = data.items || [];
  state.postsTotal = data.total || 0;

  const el = document.getElementById('posts-list');
  const pagEl = document.getElementById('posts-pagination');

  if (state.posts.length === 0) {
    el.innerHTML =
      '<div class="card"><p class="muted">Không có bài viết nào khớp bộ lọc. Hãy quét bài mới hoặc bấm "📥 Nhập kho".</p></div>';
    if (pagEl) pagEl.innerHTML = '';
    updateBulkSelectedCount();
    return;
  }

  el.innerHTML = state.posts
    .map((p) => {
      const thumbs = (p.images || [])
        .slice(0, 4)
        .map(
          (_, idx) =>
            `<img src="/api/posts/${p.id}/image/${idx}" loading="lazy" alt="img" onclick="openImageLightbox('/api/posts/${p.id}/image/${idx}')" />`
        )
        .join('');
      const extraImgs = (p.images || []).length > 4 ? `<div class="muted" style="font-size:11px; margin-top:4px;">+${p.images.length - 4} ảnh khác</div>` : '';
      const destChecks = state.destinations
        .map(
          (d) =>
            `<label class="dest-check"><input type="checkbox" class="dest-cb-${p.id}" value="${d.id}" checked /> ${esc(d.name)}</label>`
        )
        .join('');
      const jobsHtml = (p.jobs || [])
        .map(
          (j) => `<div style="font-size:12px; margin-top:4px;">
            → <strong>${esc(j.destination_name)}</strong>: ${statusBadge(j.status)}
            ${j.error_message ? `<span class="muted">(${esc(j.error_message)})</span>` : ''}
            ${j.status === 'failed' || j.status === 'paused_checkpoint' ? `<button class="btn btn-sm btn-secondary" onclick="retryJob(${j.id})">Thử lại</button>` : ''}
          </div>`
        )
        .join('');

      const isChecked = state.selectedPostIds.has(p.id);
      return `
      <div class="post-card">
        <div class="post-meta">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <input type="checkbox" class="post-select-cb" value="${p.id}" ${isChecked ? 'checked' : ''} onchange="toggleSelectPost(${p.id}, this.checked)" />
            <strong>Bài #${p.id}</strong>
            ${statusBadge(p.status)}
            ${p.is_saved ? '<span class="pill badge-success">★ Đã lưu kho</span>' : ''}
            ${p.post_date ? `<span class="pill badge-muted">📅 ${esc(p.post_date)}</span>` : ''}
            ${p.repost_count > 0 ? `<span class="pill badge-blue">🔁 Đã đăng ${p.repost_count} lần</span>` : ''}
          </div>
          <div class="btn-row">
            <button class="btn btn-sm btn-secondary" onclick="toggleSavePost(${p.id}, ${p.is_saved ? 0 : 1})">${p.is_saved ? 'Bỏ lưu kho' : '⭐ Lưu kho'}</button>
            <button class="btn btn-sm btn-secondary" onclick="rewritePost(${p.id}, 'rule')">Sửa quy tắc</button>
            <button class="btn btn-sm btn-secondary" onclick="rewritePost(${p.id}, 'ai')">AI viết lại</button>
            <button class="btn btn-sm btn-danger" onclick="deletePost(${p.id})">Xóa</button>
          </div>
        </div>

        <div class="post-body-3col">
          <div>
            ${thumbs ? `<div class="post-thumbs">${thumbs}</div>${extraImgs}` : '<span class="muted">Không có ảnh</span>'}
          </div>
          <div>
            <div style="font-weight:600; font-size:12px; color:var(--primary); margin-bottom:4px;">✎ Nội dung đăng (có thể sửa)</div>
            <textarea class="textarea post-edit-textarea" id="edited-${p.id}" rows="9">${esc(p.edited_text)}</textarea>
          </div>
          <div class="post-orig-box">
            <div style="font-weight:600; font-size:12px; margin-bottom:4px;">≡ Nội dung gốc (${esc(p.source_name || 'Kho nhập')})</div>
            <div class="post-orig-text" id="orig-text-${p.id}">${esc(p.original_text)}</div>
            <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 0; margin-top:4px; color:var(--primary);" onclick="toggleOrigExpand(${p.id}, this)">Xem đầy đủ ⌄</button>
          </div>
        </div>

        <div class="post-footer-bar">
          <div class="btn-row">
            <button class="btn btn-sm btn-secondary" onclick="savePostEdit(${p.id})">💾 Lưu sửa</button>
            <button class="btn btn-sm btn-secondary" onclick="enqueuePost(${p.id}, true, true)">Điền thử (không bấm Đăng)</button>
            <button class="btn btn-sm btn-secondary" onclick="enqueuePost(${p.id}, false, false)">Thêm vào hàng đợi</button>
          </div>
          <button class="btn btn-sm btn-primary" onclick="enqueuePost(${p.id}, true, false)">➤ Đăng ngay</button>
        </div>
        ${jobsHtml ? `<div style="margin-top:8px; padding-top:8px; border-top:1px solid var(--border);">${jobsHtml}</div>` : ''}
      </div>`;
    })
    .join('');

  const totalPages = Math.max(1, Math.ceil(state.postsTotal / state.postsPageSize));
  if (pagEl) {
    const startIdx = (state.postsPage - 1) * state.postsPageSize + 1;
    const endIdx = Math.min(state.postsTotal, state.postsPage * state.postsPageSize);
    pagEl.innerHTML = `
      <span class="muted" style="font-size:12.5px;">Hiển thị ${startIdx}–${endIdx} trong ${state.postsTotal} bài · trang ${state.postsPage}/${totalPages}</span>
      <button class="btn btn-sm btn-secondary" ${state.postsPage <= 1 ? 'disabled' : ''} onclick="goPostsPage(${state.postsPage - 1})">← Trước</button>
      <button class="btn btn-sm btn-secondary" ${state.postsPage >= totalPages ? 'disabled' : ''} onclick="goPostsPage(${state.postsPage + 1})">Sau →</button>
      <span class="muted" style="font-size:12.5px; margin-left:8px;">Đi tới trang:</span>
      <input type="number" id="posts-jump-page-input" class="input" min="1" max="${totalPages}" value="${state.postsPage}" style="width:74px; padding:5px 8px; text-align:center;" onkeydown="if(event.key==='Enter'){event.preventDefault();jumpPostsPage();}" />
      <button class="btn btn-sm btn-primary" type="button" id="btn-posts-jump-page" onclick="jumpPostsPage()">Đi</button>
    `;
  }
  updateBulkSelectedCount();
}

window.toggleOrigExpand = (id, btn) => {
  const box = document.getElementById(`orig-text-${id}`);
  if (!box) return;
  const expanded = box.classList.toggle('expanded');
  btn.textContent = expanded ? 'Thu gọn ⌃' : 'Xem đầy đủ ⌄';
};

window.goPostsPage = (page) => {
  const totalPages = Math.max(1, Math.ceil(state.postsTotal / state.postsPageSize));
  state.postsPage = Math.min(totalPages, Math.max(1, Number(page) || 1));
  loadPosts(false);
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

window.jumpPostsPage = () => {
  const input = document.getElementById('posts-jump-page-input');
  if (!input) return;
  const totalPages = Math.max(1, Math.ceil(state.postsTotal / state.postsPageSize));
  const val = parseInt(input.value, 10);
  if (!Number.isFinite(val)) return;
  const clamped = Math.min(totalPages, Math.max(1, val));
  goPostsPage(clamped);
};

window.toggleSelectPost = (id, checked) => {
  if (checked) state.selectedPostIds.add(id);
  else state.selectedPostIds.delete(id);
  updateBulkSelectedCount();
};

window.toggleSavePost = async (id, nextVal) => {
  await api(`/api/posts/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ is_saved: nextVal }),
  });
  await loadPosts(false);
  refreshStatus();
  toast(nextVal ? 'Đã lưu bài vào Kho bài.' : 'Đã bỏ lưu khỏi Kho bài.');
};

window.savePostEdit = async (id) => {
  const edited_text = document.getElementById(`edited-${id}`).value;
  await api(`/api/posts/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ edited_text }),
  });
  toast('Đã lưu nội dung bài viết.');
};

window.rewritePost = async (id, mode) => {
  try {
    toast(mode === 'ai' ? 'Đang nhờ AI viết lại nhẹ...' : 'Đang áp dụng quy tắc...');
    const updated = await api(`/api/posts/${id}/rewrite`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    document.getElementById(`edited-${id}`).value = updated.edited_text;
    toast('Đã cập nhật nội dung.');
  } catch (e) {
    toast(e.message);
  }
};

window.deletePost = async (id) => {
  await api(`/api/posts/${id}`, { method: 'DELETE' });
  await loadPosts(false);
  refreshStatus();
};

window.enqueuePost = async (id, runNow, dryRun) => {
  const edited_text = document.getElementById(`edited-${id}`).value;
  await api(`/api/posts/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ edited_text }),
  });

  const defaultDestId =
    Number(state.settings.post_destination_id) || state.destinations[0]?.id;
  if (!defaultDestId) {
    toast('Chưa có đích đăng nào! Hãy thêm ở tab Nguồn & Đích đăng.');
    return;
  }
  const destIds = [defaultDestId];

  try {
    toast(runNow ? 'Đang thực thi trên Chrome...' : 'Đã thêm vào hàng đợi.');
    await api(`/api/posts/${id}/enqueue`, {
      method: 'POST',
      body: JSON.stringify({ destination_ids: destIds, run_now: runNow, dry_run: dryRun }),
    });
    await loadPosts(false);
    refreshStatus();
  } catch (e) {
    toast(e.message);
  }
};

window.retryJob = async (jobId) => {
  await api(`/api/jobs/${jobId}/retry`, { method: 'POST' });
  await loadPosts(false);
  toast('Đã đưa job về hàng đợi.');
};

// Quick filter pills in Tab 2
document.querySelectorAll('#posts-quick-pills .pill-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    clearBulkSelection();
    document
      .querySelectorAll('#posts-quick-pills .pill-btn')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('posts-saved-filter').value = btn.dataset.savedMode;
    loadPosts(true);
  });
});

let searchDebounce = null;
document.getElementById('posts-filter').onchange = () => {
  clearBulkSelection();
  loadPosts(true);
};
document.getElementById('posts-area-filter').onchange = () => {
  clearBulkSelection();
  loadPosts(true);
};
document.getElementById('posts-search').oninput = () => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => loadPosts(true), 250);
};
document.getElementById('btn-search-posts').onclick = () => loadPosts(true);
document.getElementById('btn-clear-search').onclick = () => {
  clearBulkSelection();
  document.getElementById('posts-search').value = '';
  document.getElementById('posts-saved-filter').value = 'all';
  document.getElementById('posts-area-filter').value = 'all';
  document.getElementById('posts-filter').value = 'all';
  document
    .querySelectorAll('#posts-quick-pills .pill-btn')
    .forEach((b) => b.classList.toggle('active', b.dataset.savedMode === 'all'));
  loadPosts(true);
};

document.getElementById('btn-reapply-rules').onclick = () => {
  openModal(
    '✨ Áp dụng lại quy tắc sửa bài',
    `<form id="form-reapply-rules">
      <div class="form-group">
        <label>Phạm vi áp dụng</label>
        <select class="select" id="reapply-scope">
          <option value="all">Tất cả bài viết (kể cả Kho bài & Đã đăng)</option>
          <option value="saved">Chỉ các bài trong Kho bài</option>
          <option value="pending">Chỉ các bài Chờ duyệt</option>
        </select>
      </div>
      <div class="form-group">
        <label class="switch-label">
          <input type="checkbox" id="reapply-queued" checked />
          <span>Cập nhật luôn nội dung các bài đang chờ trong Hàng đợi</span>
        </label>
      </div>
      <p class="muted" style="font-size:12px; margin-bottom:12px;">Lưu ý: Thao tác này sẽ tạo lại nội dung đăng từ bài gốc theo SĐT, tên cần xóa và bộ hashtag mới nhất trong tab Cài đặt.</p>
      <button class="btn btn-primary" type="submit">✨ Bắt đầu áp dụng</button>
    </form>`
  );
  document.getElementById('form-reapply-rules').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const scope = document.getElementById('reapply-scope').value;
      const updateQueuedJobs = document.getElementById('reapply-queued').checked;
      closeModal();
      toast('Đang áp dụng lại quy tắc cho các bài viết...');
      const r = await api('/api/posts/reapply-rules', {
        method: 'POST',
        body: JSON.stringify({ scope, updateQueuedJobs }),
      });
      await loadPosts(false);
      await loadQueue();
      toast(
        `Đã cập nhật ${r.updatedCount} bài viết${r.updatedQueuedJobs ? ` và ${r.updatedQueuedJobs} bài trong hàng đợi` : ''}.`
      );
    } catch (err) {
      toast(err.message);
    }
  };
};

document.getElementById('bulk-select-all').onchange = (e) => {
  const checked = e.target.checked;
  for (const p of state.posts) {
    if (checked) state.selectedPostIds.add(p.id);
    else state.selectedPostIds.delete(p.id);
  }
  document.querySelectorAll('.post-select-cb').forEach((cb) => {
    cb.checked = checked;
  });
  updateBulkSelectedCount();
};

document.getElementById('btn-bulk-deselect').onclick = clearBulkSelection;

document.getElementById('btn-toggle-toolbar-pin').onclick = () => {
  const pref = localStorage.getItem('fb_toolbar_pin');
  const isSmallScreen = window.innerWidth <= 1440 || window.innerHeight <= 820;
  const currentlyPinned = pref ? pref === 'pinned' : !isSmallScreen;
  localStorage.setItem('fb_toolbar_pin', currentlyPinned ? 'unpinned' : 'pinned');
  applyToolbarPinState();
};

window.addEventListener('resize', applyToolbarPinState);
applyToolbarPinState();

// Auto-update UI
async function checkForToolUpdate({ silent = false } = {}) {
  try {
    const res = await api('/api/update/check');
    const verEl = document.getElementById('app-version-label');
    if (verEl) verEl.textContent = res.local?.shortSha || 'unknown';
    const repoEl = document.getElementById('app-update-repo');
    if (repoEl) repoEl.textContent = `${res.repo} (${res.branch})`;

    const sideBtn = document.getElementById('btn-sidebar-update');
    if (sideBtn) {
      if (res.hasUpdate) {
        sideBtn.textContent = '🔄 Có bản mới!';
        sideBtn.style.background = '#2563eb';
        sideBtn.style.color = '#ffffff';
      } else {
        sideBtn.textContent = '🔄 Kiểm tra cập nhật';
        sideBtn.style.background = 'transparent';
        sideBtn.style.color = '#cbd5e1';
      }
    }
    if (!silent) {
      openUpdateModal(res);
    }
    return res;
  } catch (e) {
    if (!silent) toast(e.message);
    return null;
  }
}

async function runToolSelfUpdate() {
  try {
    toast('Đang tải & kiểm tra bản cập nhật mới từ GitHub...');
    const res = await api('/api/update/apply', { method: 'POST' });
    closeModal();
    toast(
      `Đã cập nhật lên ${res.remote?.shortSha || 'bản mới'}! Đang khởi động lại tool...`
    );
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const ping = await fetch('/api/status');
        if (ping.ok) {
          window.location.reload();
          return;
        }
      } catch {
        // wait for restart
      }
    }
    window.location.reload();
  } catch (e) {
    toast(e.message);
  }
}

function openUpdateModal(info) {
  const hasUpd = Boolean(info?.hasUpdate);
  const localSha = info?.local?.shortSha || 'chưa rõ';
  const remoteSha = info?.remote?.shortSha || 'chưa rõ';
  const remoteMsg = info?.remote?.message || '';
  const remoteDate = info?.remote?.date ? new Date(info.remote.date).toLocaleString('vi-VN') : '';

  openModal(
    '🔄 Cập nhật FB Repost Studio',
    `<div>
      <div class="item-row"><span class="muted">Kho GitHub</span><strong>${esc(info?.repo || 'pongpz/fb-repost-studio')} (${esc(info?.branch || 'main')})</strong></div>
      <div class="item-row"><span class="muted">Phiên bản hiện tại</span><strong>${esc(localSha)}</strong></div>
      <div class="item-row"><span class="muted">Bản mới nhất trên GitHub</span><strong>${esc(remoteSha)}</strong></div>
      ${remoteMsg ? `<div class="item-row"><span class="muted">Nội dung</span><span>${esc(remoteMsg)}</span></div>` : ''}
      ${remoteDate ? `<div class="item-row"><span class="muted">Thời gian</span><span>${esc(remoteDate)}</span></div>` : ''}
      <div style="margin-top:12px;">
        ${
          hasUpd
            ? '<span class="pill badge-blue">✨ Có bản cập nhật mới! Dữ liệu, ảnh & cookie sẽ được giữ nguyên 100%.</span>'
            : '<span class="pill badge-success">✓ Bạn đang dùng phiên bản mới nhất.</span>'
        }
      </div>
      <div class="btn-row" style="justify-content:flex-end; margin-top:14px;">
        <button type="button" class="btn btn-primary" id="btn-modal-apply-update">⬇️ ${hasUpd ? 'Cập nhật ngay & khởi động lại' : 'Cập nhật lại từ GitHub'}</button>
      </div>
    </div>`
  );
  document.getElementById('btn-modal-apply-update').onclick = runToolSelfUpdate;
}

document.getElementById('btn-sidebar-update').onclick = () =>
  checkForToolUpdate({ silent: false });
document.getElementById('btn-check-update').onclick = () =>
  checkForToolUpdate({ silent: false });
document.getElementById('btn-apply-update').onclick = runToolSelfUpdate;

// Smart BĐS Duplicate Scanner Modal
async function openDuplicateScannerModal(scope = 'saved') {
  try {
    toast('Đang quét & phân tích bài trùng theo thông số lô đất...');
    const res = await api('/api/posts/scan-duplicates', {
      method: 'POST',
      body: JSON.stringify({ scope, apply: false }),
    });
    if (!res.clusterCount) {
      return toast(`Đã quét ${res.totalScanned} bài: không phát hiện bài trùng nào!`);
    }

    const clustersHtml = res.clusters
      .map(
        (c, idx) => `<div class="card" style="padding:10px 12px; margin-bottom:10px;">
          <div style="font-size:12px; font-weight:700; color:var(--muted); margin-bottom:6px;">Cụm #${idx + 1} (${1 + c.duplicates.length} bài cùng lô/nội dung)</div>
          <div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px 10px; margin-bottom:6px;">
            <div style="font-size:12px;"><strong>✅ Giữ lại · Bài #${c.keeper.id}</strong> <span class="pill badge-success">${esc(c.keeper.status)}</span> <span class="muted">(${c.keeper.image_count} ảnh)</span></div>
            <div class="muted" style="font-size:12px; margin-top:3px;">${esc(c.keeper.snippet)}</div>
          </div>
          ${c.duplicates
            .map(
              (d) => `<label style="display:flex; gap:8px; align-items:flex-start; padding:6px 8px; border:1px solid var(--border); border-radius:8px; margin-top:4px; cursor:pointer;">
                <input type="checkbox" class="dup-del-cb" value="${d.id}" checked style="margin-top:3px;" />
                <div style="font-size:12px; flex:1;">
                  <div><strong>Bài #${d.id}</strong> <span class="pill badge-warn">${esc(d.reason)}</span> <span class="pill badge-muted">${esc(d.status)}</span> <span class="muted">(${d.image_count} ảnh)</span></div>
                  <div class="muted" style="margin-top:2px;">${esc(d.snippet)}</div>
                </div>
              </label>`
            )
            .join('')}
        </div>`
      )
      .join('');

    openModal(
      `🧹 Phát hiện ${res.duplicateCount} bài trùng (${res.clusterCount} cụm)`,
      `<div style="max-width:740px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
          <div class="btn-row">
            <button type="button" class="btn btn-sm ${scope === 'saved' ? 'btn-primary' : 'btn-secondary'}" id="dup-scope-saved">Chỉ Kho bài</button>
            <button type="button" class="btn btn-sm ${scope === 'all' ? 'btn-primary' : 'btn-secondary'}" id="dup-scope-all">Tất cả bài</button>
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-sm btn-ghost" id="dup-select-all">Chọn hết</button>
            <button type="button" class="btn btn-sm btn-ghost" id="dup-select-none">Bỏ chọn</button>
          </div>
        </div>
        <div style="max-height:52vh; overflow:auto; padding-right:4px;">${clustersHtml}</div>
        <div class="btn-row" style="justify-content:flex-end; margin-top:12px;">
          <button type="button" class="btn btn-secondary" id="btn-dup-unsave">⭐ Bỏ khỏi Kho bài</button>
          <button type="button" class="btn btn-danger" id="btn-dup-delete">🗑️ Xóa các bài trùng đã chọn</button>
        </div>
      </div>`
    );

    document.getElementById('dup-scope-saved').onclick = () => openDuplicateScannerModal('saved');
    document.getElementById('dup-scope-all').onclick = () => openDuplicateScannerModal('all');
    document.getElementById('dup-select-all').onclick = () =>
      document.querySelectorAll('.dup-del-cb').forEach((c) => (c.checked = true));
    document.getElementById('dup-select-none').onclick = () =>
      document.querySelectorAll('.dup-del-cb').forEach((c) => (c.checked = false));

    const runAction = async (action) => {
      const deleteIds = Array.from(document.querySelectorAll('.dup-del-cb:checked')).map((c) =>
        Number(c.value)
      );
      if (!deleteIds.length) return toast('Chưa chọn bài trùng nào!');
      const r = await api('/api/posts/scan-duplicates', {
        method: 'POST',
        body: JSON.stringify({ scope, apply: true, action, deleteIds }),
      });
      closeModal();
      await loadPosts(false);
      refreshStatus();
      toast(
        action === 'unsave'
          ? `Đã bỏ ${r.affectedCount} bài trùng khỏi Kho bài.`
          : `Đã xóa ${r.affectedCount} bài trùng.`
      );
    };

    document.getElementById('btn-dup-unsave').onclick = () => runAction('unsave');
    document.getElementById('btn-dup-delete').onclick = () => runAction('delete');
  } catch (e) {
    toast(e.message);
  }
}

document.getElementById('btn-scan-duplicates').onclick = () =>
  openDuplicateScannerModal('saved');
document.getElementById('btn-settings-scan-duplicates').onclick = () =>
  openDuplicateScannerModal('saved');

setTimeout(() => checkForToolUpdate({ silent: true }), 3000);

document.getElementById('btn-bulk-save').onclick = async () => {
  const ids = Array.from(state.selectedPostIds);
  if (!ids.length) return toast('Chưa chọn bài viết nào!');
  const r = await api('/api/posts/bulk', {
    method: 'POST',
    body: JSON.stringify({ action: 'save', ids }),
  });
  clearBulkSelection();
  await loadPosts(false);
  refreshStatus();
  toast(`Đã lưu ${r.count} bài vào Kho bài.`);
};

document.getElementById('btn-bulk-unsave').onclick = async () => {
  const ids = Array.from(state.selectedPostIds);
  if (!ids.length) return toast('Chưa chọn bài viết nào!');
  const r = await api('/api/posts/bulk', {
    method: 'POST',
    body: JSON.stringify({ action: 'unsave', ids }),
  });
  clearBulkSelection();
  await loadPosts(false);
  refreshStatus();
  toast(`Đã bỏ lưu ${r.count} bài.`);
};

document.getElementById('btn-bulk-delete').onclick = async () => {
  const ids = Array.from(state.selectedPostIds);
  if (!ids.length) return toast('Chưa chọn bài viết nào!');
  if (!confirm(`Xóa vĩnh viễn ${ids.length} bài viết đã chọn?`)) return;
  const r = await api('/api/posts/bulk', {
    method: 'POST',
    body: JSON.stringify({ action: 'delete', ids }),
  });
  clearBulkSelection();
  await loadPosts(false);
  refreshStatus();
  toast(`Đã xóa ${r.count} bài viết.`);
};

document.getElementById('btn-bulk-ai-rewrite').onclick = async () => {
  const ids = Array.from(state.selectedPostIds);
  if (!ids.length) return toast('Chưa chọn bài viết nào!');
  if (!confirm(`Dùng AI viết lại ${ids.length} bài viết đã chọn?`)) return;

  const btn = document.getElementById('btn-bulk-ai-rewrite');
  const origLabel = btn.textContent;
  btn.disabled = true;

  let doneCount = 0;
  let successCount = 0;
  let failCount = 0;
  const batchSize = 3;

  try {
    for (let i = 0; i < ids.length; i += batchSize) {
      const batch = ids.slice(i, i + batchSize);
      btn.textContent = `🤖 Đang viết ${Math.min(i + batch.length, ids.length)}/${ids.length}...`;
      const r = await api('/api/posts/bulk', {
        method: 'POST',
        body: JSON.stringify({ action: 'ai_rewrite', ids: batch }),
      });
      doneCount += batch.length;
      successCount += r.count || 0;
      failCount += r.failed || 0;
      for (const up of r.updatedPosts || []) {
        const ta = document.getElementById(`edited-${up.id}`);
        if (ta) ta.value = up.edited_text;
      }
    }
    clearBulkSelection();
    await loadPosts(false);
    await loadQueue();
    toast(
      `AI đã viết lại ${successCount}/${doneCount} bài${failCount ? ` (${failCount} bài lỗi)` : ''}.`
    );
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = origLabel;
  }
};

document.getElementById('btn-bulk-edit').onclick = () => {
  const ids = Array.from(state.selectedPostIds);
  if (!ids.length) return toast('Chưa chọn bài viết nào!');
  openModal(
    `Sửa hàng loạt (${ids.length} bài)`,
    `<form id="form-bulk-edit">
      <div class="form-group"><label class="switch-label"><input type="checkbox" id="bulk-ai-rewrite" /><span>🤖 Viết lại nội dung bằng AI (+ gắn liên hệ & hashtag khu vực)</span></label></div>
      <div class="form-group"><label class="switch-label"><input type="checkbox" id="bulk-reapply" /><span>Áp dụng lại quy tắc (xóa SĐT/tên cũ, gắn liên hệ & hashtag khu vực)</span></label></div>
      <div class="form-row">
        <div class="form-group"><label>Tìm chữ (tùy chọn)</label><input class="input" id="bulk-find" /></div>
        <div class="form-group"><label>Thay bằng</label><input class="input" id="bulk-replace" /></div>
      </div>
      <div class="form-group"><label>Thêm đoạn đầu (tùy chọn)</label><input class="input" id="bulk-prefix" /></div>
      <div class="form-group"><label>Thêm đoạn cuối (tùy chọn)</label><input class="input" id="bulk-suffix" /></div>
      <button class="btn btn-primary" type="submit">💾 Áp dụng cho ${ids.length} bài</button>
    </form>`
  );
  document.getElementById('form-bulk-edit').onsubmit = async (e) => {
    e.preventDefault();
    const r = await api('/api/posts/bulk', {
      method: 'POST',
      body: JSON.stringify({
        action: 'edit',
        ids,
        ai_rewrite: document.getElementById('bulk-ai-rewrite').checked,
        reapply_rules: document.getElementById('bulk-reapply').checked,
        find: document.getElementById('bulk-find').value,
        replace: document.getElementById('bulk-replace').value,
        prefix: document.getElementById('bulk-prefix').value,
        suffix: document.getElementById('bulk-suffix').value,
      }),
    });
    closeModal();
    clearBulkSelection();
    await loadPosts(false);
    await loadQueue();
    toast(`Đã sửa ${r.count} bài viết.`);
  };
};

document.getElementById('btn-bulk-enqueue').onclick = async () => {
  const ids = Array.from(state.selectedPostIds);
  if (!ids.length) return toast('Chưa chọn bài viết nào!');
  const defaultDestId =
    Number(state.settings.post_destination_id) || state.destinations[0]?.id;
  if (!defaultDestId) return toast('Chưa có đích đăng nào!');
  const destIds = [defaultDestId];
  const r = await api('/api/posts/bulk', {
    method: 'POST',
    body: JSON.stringify({
      action: 'enqueue',
      ids,
      destination_ids: destIds,
      allow_repost: true,
    }),
  });
  clearBulkSelection();
  await loadPosts(false);
  refreshStatus();
  toast(`Đã đưa ${r.count} lượt đăng vào hàng đợi.`);
};

document.getElementById('btn-import-folder').onclick = () => {
  openModal(
    'Nhập kho bài từ thư mục đã cào',
    `<form id="form-import-folder">
      <div class="form-group">
        <label>Đường dẫn thư mục chứa posts.json</label>
        <input class="input" id="import-folder-path" required value="" placeholder="${state.platform === 'darwin' ? '/Users/ten_ban/Desktop/output' : 'C:\\\\path\\\\to\\\\output'}" />
      </div>
      <button class="btn btn-primary" type="submit">📥 Bắt đầu nhập</button>
    </form>`
  );
  document.getElementById('form-import-folder').onsubmit = async (e) => {
    e.preventDefault();
    const folder_path = document.getElementById('import-folder-path').value.trim();
    try {
      toast('Đang nhập kho bài...');
      const r = await api('/api/posts/import-folder', {
        method: 'POST',
        body: JSON.stringify({ folder_path }),
      });
      closeModal();
      await loadPosts(true);
      refreshStatus();
      toast(`Đã nhập ${r.imported} bài mới vào Kho bài!`);
    } catch (err) {
      toast(err.message);
    }
  };
};

// Settings
function renderRules() {
  const el = document.getElementById('rules-editor');
  el.innerHTML = state.rules
    .map(
      (r, idx) => `
      <div class="rule-row">
        <input class="input" placeholder="Tìm chữ..." value="${esc(r.find)}" onchange="state.rules[${idx}].find=this.value" />
        <input class="input" placeholder="Thay bằng..." value="${esc(r.replace)}" onchange="state.rules[${idx}].replace=this.value" />
        <button class="btn btn-sm btn-danger" type="button" onclick="state.rules.splice(${idx},1);renderRules()">X</button>
      </div>`
    )
    .join('');
}
window.renderRules = renderRules;

document.getElementById('btn-add-rule').onclick = () => {
  state.rules.push({ find: '', replace: '' });
  renderRules();
};

async function loadSettings() {
  const s = await api('/api/settings');
  state.settings = s;
  document.getElementById('set-default-rewrite-mode').value = s.default_rewrite_mode || 'rule';
  document.getElementById('set-default-prefix').value = s.default_prefix || '';
  document.getElementById('set-default-footer').value = s.default_footer || '';
  document.getElementById('set-default-hashtags').value = s.default_hashtags || '';
  document.getElementById('set-contact-replacement').value = s.contact_replacement || '';
  document.getElementById('set-strip-names').value = s.strip_phone_and_names || '';
  document.getElementById('set-hashtag-lines').value = s.hashtag_blank_lines || '3';
  document.getElementById('set-hashtags-phuochai').value = s.hashtags_phuoc_hai || '';
  document.getElementById('set-hashtags-datdo').value = s.hashtags_dat_do || '';
  document.getElementById('set-hashtags-other').value = s.hashtags_other || '';
  document.getElementById('set-ai-provider').value = s.ai_provider || 'gemini';
  document.getElementById('set-ai-api-key').value = s.ai_api_key || '';
  document.getElementById('set-ai-model').value = s.ai_model || 'gemini-2.5-flash';
  document.getElementById('set-ai-prompt').value = s.ai_prompt || '';
  document.getElementById('set-mouse-speed').value = s.mouse_speed || 'normal';
  document.getElementById('set-delay-posts').value = s.delay_between_posts_sec || '45';
  document.getElementById('set-scan-interval').value = s.scan_interval_minutes || '30';
  document.getElementById('set-auto-approve').value = s.auto_approve_scraped || '0';
  document.getElementById('set-show-cursor').checked = s.show_mouse_cursor !== '0';
  document.getElementById('set-mouse-wander').checked = s.mouse_wander_enabled !== '0';
  document.getElementById('set-keep-browser-batch').checked = s.keep_browser_during_batch !== '0';
  document.getElementById('set-idle-browse').checked = s.idle_browse_enabled !== '0';
  document.getElementById('set-win-notify').checked = s.windows_notify_enabled !== '0';
  document.getElementById('set-max-retry').value = s.max_retry_attempts ?? '2';
  document.getElementById('set-retry-delay').value = s.retry_delay_sec || '20';
  document.getElementById('set-concurrency-mode').value = s.task_concurrency_mode || 'parallel_by_account';
  document.getElementById('set-max-parallel').value = s.max_parallel_accounts || '2';
  document.getElementById('set-scrape-headless').checked = s.scrape_headless === '1';
  document.getElementById('set-headless').checked = s.headless === '1';
  document.getElementById('set-filter-watermark').checked = s.filter_image_watermark !== '0';
  document.getElementById('set-watermark-action').value = s.watermark_action || 'skip_post';
  document.getElementById('set-watermark-keywords').value = s.image_watermark_keywords || '';

  const pubDelayEl = document.getElementById('pub-action-delay');
  if (pubDelayEl) {
    pubDelayEl.value = s.post_action_delay_sec || '6';
    document.getElementById('pub-batch-limit').value = s.post_batch_limit || '3';
    document.getElementById('pub-between-delay').value = s.delay_between_posts_sec || '45';
    document.getElementById('pub-order').value = s.post_order || 'newest';
    updateBetweenHelper();
  }

  try {
    const fav = JSON.parse(s.favorite_groups_json || '[]');
    if (Array.isArray(fav) && fav.length > 0) {
      fetchedGroupsCache = fav.map((g) => g.name).filter(Boolean);
    }
  } catch {
    // ignore
  }

  try {
    state.rules = JSON.parse(s.rule_replacements_json || '[]');
  } catch {
    state.rules = [];
  }
  renderRules();
  renderSourcesGroupsGrid();
}

document.getElementById('btn-save-settings').onclick = async () => {
  const payload = {
    default_rewrite_mode: document.getElementById('set-default-rewrite-mode').value,
    default_prefix: document.getElementById('set-default-prefix').value,
    default_footer: document.getElementById('set-default-footer').value,
    default_hashtags: document.getElementById('set-default-hashtags').value,
    contact_replacement: document.getElementById('set-contact-replacement').value,
    strip_phone_and_names: document.getElementById('set-strip-names').value,
    hashtag_blank_lines: document.getElementById('set-hashtag-lines').value,
    hashtags_phuoc_hai: document.getElementById('set-hashtags-phuochai').value,
    hashtags_dat_do: document.getElementById('set-hashtags-datdo').value,
    hashtags_other: document.getElementById('set-hashtags-other').value,
    rule_replacements_json: JSON.stringify(state.rules.filter((r) => r.find)),
    ai_provider: document.getElementById('set-ai-provider').value,
    ai_api_key: document.getElementById('set-ai-api-key').value,
    ai_model: document.getElementById('set-ai-model').value,
    ai_prompt: document.getElementById('set-ai-prompt').value,
    mouse_speed: document.getElementById('set-mouse-speed').value,
    delay_between_posts_sec: document.getElementById('set-delay-posts').value,
    scan_interval_minutes: document.getElementById('set-scan-interval').value,
    auto_approve_scraped: document.getElementById('set-auto-approve').value,
    show_mouse_cursor: document.getElementById('set-show-cursor').checked ? '1' : '0',
    mouse_wander_enabled: document.getElementById('set-mouse-wander').checked ? '1' : '0',
    keep_browser_during_batch: document.getElementById('set-keep-browser-batch').checked ? '1' : '0',
    idle_browse_enabled: document.getElementById('set-idle-browse').checked ? '1' : '0',
    windows_notify_enabled: document.getElementById('set-win-notify').checked ? '1' : '0',
    max_retry_attempts: document.getElementById('set-max-retry').value,
    retry_delay_sec: document.getElementById('set-retry-delay').value,
    task_concurrency_mode: document.getElementById('set-concurrency-mode').value,
    max_parallel_accounts: document.getElementById('set-max-parallel').value,
    scrape_headless: document.getElementById('set-scrape-headless').checked ? '1' : '0',
    headless: document.getElementById('set-headless').checked ? '1' : '0',
    filter_image_watermark: document.getElementById('set-filter-watermark').checked ? '1' : '0',
    watermark_action: document.getElementById('set-watermark-action').value,
    image_watermark_keywords: document.getElementById('set-watermark-keywords').value,
  };
  await api('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
  toast('Đã lưu tất cả cài đặt!');
};

async function runTestRewrite(mode) {
  const text = document.getElementById('test-rewrite-input').value;
  const out = document.getElementById('test-rewrite-output');
  try {
    const res = await api('/api/settings/test-rewrite', {
      method: 'POST',
      body: JSON.stringify({ text, mode }),
    });
    out.textContent = res.result;
    out.classList.remove('hidden');
  } catch (e) {
    toast(e.message);
  }
}

document.getElementById('btn-test-rule').onclick = () => runTestRewrite('rule');
document.getElementById('btn-test-ai').onclick = () => runTestRewrite('ai');

document.getElementById('btn-cleanup-posts').onclick = async () => {
  try {
    toast('Đang dọn bài không ảnh / không phải BĐS...');
    const r = await api('/api/posts/cleanup', { method: 'POST' });
    await loadPosts(true);
    refreshStatus();
    toast(`Đã xóa ${r.totalDeleted} bài.`);
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-scan-watermarks').onclick = async () => {
  try {
    toast('Đang quét OCR toàn bộ ảnh trong kho (vui lòng chờ)...');
    const preview = await api('/api/posts/scan-watermarks', {
      method: 'POST',
      body: JSON.stringify({ dryRun: true }),
    });
    if (!preview.flaggedCount) {
      return toast(`Đã quét ${preview.scannedImages} ảnh: không có bài nào dính logo/SĐT bên khác!`);
    }
    const sample = preview.flaggedPosts
      .slice(0, 5)
      .map((p) => `- Bài #${p.id}: ${p.reasons.join(', ')}`)
      .join('\n');
    if (
      !confirm(
        `Phát hiện ${preview.flaggedCount} bài có ảnh dính logo/SĐT bên khác (trong ${preview.scannedImages} ảnh):\n\n${sample}\n\nBạn có muốn xử lý/xóa các bài này không?`
      )
    ) {
      return;
    }
    const res = await api('/api/posts/scan-watermarks', {
      method: 'POST',
      body: JSON.stringify({ dryRun: false }),
    });
    await loadPosts(true);
    refreshStatus();
    toast(`Đã xử lý xong: xóa ${res.deletedPosts} bài, lọc ${res.cleanedImages} ảnh.`);
  } catch (e) {
    toast(e.message);
  }
};

// Overview actions
document.getElementById('auto-mode-toggle').onchange = async (e) => {
  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ auto_mode_enabled: e.target.checked ? '1' : '0' }),
  });
  toast(e.target.checked ? 'Đã bật chế độ Auto.' : 'Đã tắt chế độ Auto.');
};

async function runScanTodayToVault() {
  try {
    toast('Đang cào bài hôm nay (chỉ thêm bài không trùng vào Kho)...');
    const r = await api('/api/sources/scan-today', { method: 'POST' });
    toast(`Cào hôm nay xong: lưu ${r.inserted} bài (${r.savedToVault || 0} bài mới vào Kho, ${r.todayOnlyDuplicate || 0} trùng cũ chỉ ở mục Hôm nay, bỏ qua ${r.skipped} đã quét).`);
    await loadPosts(true);
    refreshStatus();
  } catch (e) {
    toast(e.message);
  }
}
window.runScanTodayToVault = runScanTodayToVault;

document.getElementById('btn-scan-today').onclick = runScanTodayToVault;
document.getElementById('btn-quick-scan-today').onclick = runScanTodayToVault;
document.getElementById('btn-posts-scan-today').onclick = runScanTodayToVault;

document.getElementById('btn-scan-all').onclick = async () => {
  try {
    toast('Đang quét tất cả nguồn...');
    const r = await api('/api/sources/scan-all', { method: 'POST' });
    toast(`Quét xong ${r.scannedSources} nguồn, thêm ${r.inserted} bài mới.`);
    await loadPosts(true);
    refreshStatus();
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-run-queue').onclick = () => openRunQueueModal();

document.getElementById('btn-clear-logs').onclick = async () => {
  await api('/api/logs', { method: 'DELETE' });
  refreshLogs();
};

const btnShutdown = document.getElementById('btn-shutdown-server');
if (btnShutdown) {
  btnShutdown.onclick = async () => {
    if (!confirm('Tắt hẳn FB Repost Studio?')) return;
    try {
      await api('/api/server/shutdown', { method: 'POST' });
      toast('Đã tắt server FB Repost Studio.');
    } catch {}
  };
}

// Publish Config Tab
let fetchedGroupsCache = [];

document.querySelectorAll('#pub-source-seg .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document
      .querySelectorAll('#pub-source-seg .seg-btn')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('pub-source-mode').value = btn.dataset.val;
  });
});

function updateBetweenHelper() {
  const sec = Number(document.getElementById('pub-between-delay').value) || 0;
  const min = (sec / 60).toFixed(1).replace(/\.0$/, '');
  document.getElementById('pub-between-helper').textContent = `(= ${min} phút)`;
}

function getSelectedPublishGroups() {
  return document
    .getElementById('pub-groups-textarea')
    .value.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function updatePublishGroupsCount() {
  const count = getSelectedPublishGroups().length;
  document.getElementById('pub-groups-count').textContent = `${count} NHÓM ĐÃ CHỌN`;
}

function renderSourcesGroupsGrid() {
  const grid = document.getElementById('sources-groups-grid');
  const pill = document.getElementById('sources-groups-pill');
  if (!grid) return;
  if (pill) pill.textContent = `${fetchedGroupsCache.length} NHÓM`;
  grid.innerHTML = fetchedGroupsCache.length
    ? fetchedGroupsCache
        .map(
          (g) => `<div class="group-card">
            <div>
              <div class="group-card-title">✓ ${esc(g)}</div>
              <div class="group-card-sub">Tên nhóm đã lưu chính xác</div>
            </div>
          </div>`
        )
        .join('')
    : '<span class="muted">Chưa có nhóm nào được lưu.</span>';
}

function getPublishGroupItems() {
  const destId = Number(document.getElementById('pub-dest-select')?.value);
  const dest = state.destinations.find((d) => d.id === destId);
  const acc = dest ? state.accounts.find((a) => a.id === dest.account_id) : null;
  if (acc && Array.isArray(acc.scanned_groups) && acc.scanned_groups.length > 0) {
    return acc.scanned_groups;
  }
  return fetchedGroupsCache.map((g) =>
    typeof g === 'string'
      ? { name: g, url: '', member_count: null, member_count_text: '' }
      : g
  );
}

function getFilteredPublishGroups() {
  const items = getPublishGroupItems();
  const filter = (document.getElementById('pub-group-filter')?.value || '')
    .trim()
    .toLowerCase();
  const minMembers = Number(document.getElementById('pub-group-min-members')?.value || 0);
  const sortMode = document.getElementById('pub-group-sort')?.value || 'members_desc';
  const selectedSet = new Set(getSelectedPublishGroups());

  const filtered = items.filter((g) => {
    const name = String(g.name || '');
    if (filter && !name.toLowerCase().includes(filter)) return false;
    if (minMembers > 0 && (!g.member_count || g.member_count < minMembers)) return false;
    return true;
  });

  filtered.sort((a, b) => {
    if (sortMode === 'selected_first') {
      const sa = selectedSet.has(a.name) ? 1 : 0;
      const sb = selectedSet.has(b.name) ? 1 : 0;
      if (sb !== sa) return sb - sa;
    }
    if (sortMode === 'members_asc') {
      const ca = a.member_count || Number.MAX_SAFE_INTEGER;
      const cb = b.member_count || Number.MAX_SAFE_INTEGER;
      if (ca !== cb) return ca - cb;
    } else if (sortMode === 'members_desc' || sortMode === 'selected_first') {
      const ca = a.member_count || 0;
      const cb = b.member_count || 0;
      if (cb !== ca) return cb - ca;
    }
    return String(a.name).localeCompare(String(b.name), 'vi');
  });

  return filtered;
}

function renderPublishGroupsChecklist() {
  const box = document.getElementById('pub-groups-checklist');
  if (!box) return;
  const items = getPublishGroupItems();
  if (!items.length) {
    box.innerHTML = '<span class="muted">Bấm "🔍 Quét tất cả nhóm của nick" để tải toàn bộ nhóm & số thành viên.</span>';
    return;
  }
  const selectedSet = new Set(getSelectedPublishGroups());
  const visible = getFilteredPublishGroups();
  if (!visible.length) {
    box.innerHTML = '<span class="muted">Không có nhóm nào khớp bộ lọc hiện tại.</span>';
    return;
  }
  box.innerHTML = visible
    .map((g) => {
      const sel = selectedSet.has(g.name);
      const sub = g.member_count_text
        ? `👥 ${esc(g.member_count_text)}`
        : 'Chưa rõ số thành viên';
      return `<label class="group-card ${sel ? 'selected' : ''}">
        <input type="checkbox" class="pub-group-cb" value="${esc(g.name)}" ${sel ? 'checked' : ''} />
        <div>
          <div class="group-card-title">${esc(g.name)}</div>
          <div class="group-card-sub">${sub}</div>
        </div>
      </label>`;
    })
    .join('');

  box.querySelectorAll('.pub-group-cb').forEach((cb) => {
    cb.onchange = () => {
      const current = new Set(getSelectedPublishGroups());
      if (cb.checked) current.add(cb.value);
      else current.delete(cb.value);
      document.getElementById('pub-groups-textarea').value = Array.from(current).join('\n');
      cb.closest('.group-card')?.classList.toggle('selected', cb.checked);
      updatePublishGroupsCount();
    };
  });
}

function updatePublishReadyBadge() {
  const destId = Number(document.getElementById('pub-dest-select').value);
  const badge = document.getElementById('pub-ready-badge');
  const accPill = document.getElementById('pub-account-pill');
  const dest = state.destinations.find((d) => d.id === destId);
  if (accPill && dest) {
    const ok = dest.account_status === 'logged_in';
    accPill.className = `pill ${ok ? 'badge-success' : 'badge-warn'}`;
    accPill.textContent = `● Profile #${dest.account_id} · ${ok ? 'Đã đăng nhập' : 'Chưa đăng nhập'}`;
  }
  if (!destId) {
    badge.textContent = '0 bài chưa đăng';
    return;
  }
  const ready = state.posts.filter((p) => {
    if (p.status === 'ignored') return false;
    return !(p.jobs || []).some(
      (j) => j.destination_id === destId && j.status === 'success'
    );
  }).length;
  badge.textContent = `${ready} bài chưa đăng`;
}

function syncPublishTab() {
  const sel = document.getElementById('pub-dest-select');
  if (!sel) return;
  const prevVal = sel.value || state.settings.post_destination_id || '';
  sel.innerHTML = state.destinations.length
    ? state.destinations
        .map(
          (d) =>
            `<option value="${d.id}">${esc(d.name)} (${d.type === 'page' ? 'Fanpage' : 'Profile'})</option>`
        )
        .join('')
    : '<option value="">-- Chưa có đích đăng --</option>';
  if (prevVal && state.destinations.some((d) => String(d.id) === String(prevVal))) {
    sel.value = prevVal;
  }
  const dest = state.destinations.find((d) => String(d.id) === String(sel.value));
  document.getElementById('pub-groups-textarea').value = (
    dest?.share_groups || []
  ).join('\n');
  updatePublishGroupsCount();
  updatePublishReadyBadge();
  renderPublishGroupsChecklist();
}

document.getElementById('pub-dest-select').onchange = () => {
  const dest = state.destinations.find(
    (d) => String(d.id) === String(document.getElementById('pub-dest-select').value)
  );
  document.getElementById('pub-groups-textarea').value = (
    dest?.share_groups || []
  ).join('\n');
  updatePublishGroupsCount();
  updatePublishReadyBadge();
  renderPublishGroupsChecklist();
};

document.getElementById('pub-between-delay').oninput = updateBetweenHelper;
document.getElementById('pub-group-filter').oninput = renderPublishGroupsChecklist;
document.getElementById('pub-group-sort').onchange = renderPublishGroupsChecklist;
document.getElementById('pub-group-min-members').onchange = renderPublishGroupsChecklist;
document.getElementById('pub-groups-textarea').oninput = () => {
  updatePublishGroupsCount();
  renderPublishGroupsChecklist();
};

document.getElementById('btn-pub-select-visible').onclick = () => {
  const current = new Set(getSelectedPublishGroups());
  for (const g of getFilteredPublishGroups()) {
    if (g.name) current.add(g.name);
  }
  document.getElementById('pub-groups-textarea').value = Array.from(current).join('\n');
  updatePublishGroupsCount();
  renderPublishGroupsChecklist();
};

document.getElementById('btn-pub-clear-groups').onclick = () => {
  document.getElementById('pub-groups-textarea').value = '';
  updatePublishGroupsCount();
  renderPublishGroupsChecklist();
};

document.getElementById('btn-pub-fetch-groups').onclick = async () => {
  const destId = Number(document.getElementById('pub-dest-select').value);
  const dest = state.destinations.find((d) => d.id === destId);
  if (!dest) return toast('Hãy chọn đích đăng trước!');
  try {
    toast('Đang mở Chrome quét toàn bộ nhóm & số thành viên của nick...');
    const res = await api(`/api/accounts/${dest.account_id}/fetch-groups`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'scan' }),
    });
    await loadAccounts();
    renderPublishGroupsChecklist();
    toast(`Đã quét ${res.total || (res.groups || []).length} nhóm!`);
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-pub-edit-fav-groups').onclick = async () => {
  try {
    const data = await api('/api/favorite-groups');
    const urlsText = (data.groups || []).map((g) => g.url || g.name).join('\n');
    openModal(
      'Sửa danh sách nhóm quen thuộc',
      `<form id="form-fav-groups">
        <div class="form-group">
          <label>Mỗi dòng 1 link nhóm Facebook (tool sẽ tự lấy tên nhóm mới nếu bạn thêm link mới)</label>
          <textarea class="textarea" id="fav-groups-urls-input" rows="10" required>${esc(urlsText)}</textarea>
        </div>
        <button class="btn btn-primary" type="submit">💾 Lưu danh sách nhóm</button>
      </form>`
    );
    document.getElementById('form-fav-groups').onsubmit = async (e) => {
      e.preventDefault();
      const urls = document
        .getElementById('fav-groups-urls-input')
        .value.split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      try {
        toast('Đang cập nhật & lấy tên nhóm...');
        const saved = await api('/api/favorite-groups', {
          method: 'PUT',
          body: JSON.stringify({ urls }),
        });
        fetchedGroupsCache = (saved.groups || []).map((g) => g.name).filter(Boolean);
        renderPublishGroupsChecklist();
        renderSourcesGroupsGrid();
        closeModal();
        toast(`Đã lưu ${fetchedGroupsCache.length} nhóm quen thuộc.`);
      } catch (err) {
        toast(err.message);
      }
    };
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-pub-save').onclick = async () => {
  const destId = Number(document.getElementById('pub-dest-select').value);
  const shareGroups = getSelectedPublishGroups();
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        post_action_delay_sec: document.getElementById('pub-action-delay').value,
        post_batch_limit: document.getElementById('pub-batch-limit').value,
        delay_between_posts_sec: document.getElementById('pub-between-delay').value,
        post_order: document.getElementById('pub-order').value,
        post_destination_id: String(destId || ''),
      }),
    });
    if (destId) {
      await api(`/api/destinations/${destId}`, {
        method: 'PUT',
        body: JSON.stringify({ share_groups: shareGroups }),
      });
      await loadSourcesAndDests();
    }
    toast('Đã lưu cấu hình đăng bài!');
  } catch (e) {
    toast(e.message);
  }
};

async function triggerBatchPublish(dryRun) {
  const destination_id = Number(document.getElementById('pub-dest-select').value);
  if (!destination_id) return toast('Hãy chọn đích đăng!');
  try {
    const r = await api('/api/publish/run', {
      method: 'POST',
      body: JSON.stringify({
        destination_id,
        max_posts: Number(document.getElementById('pub-batch-limit').value) || 3,
        action_delay_sec: Number(document.getElementById('pub-action-delay').value) || 6,
        delay_between_posts_sec: Number(document.getElementById('pub-between-delay').value) || 45,
        share_groups: getSelectedPublishGroups(),
        order: document.getElementById('pub-order').value,
        post_source_mode: document.getElementById('pub-source-mode')?.value || 'unposted',
        dry_run: dryRun,
      }),
    });
    toast(
      dryRun
        ? 'Đang mở Chrome điền thử 1 bài...'
        : r.status === 'queued'
        ? `Đã xếp hàng đợi tác vụ #${r.taskId} (${r.totalSelected} bài) — sẽ tự chạy khi tới lượt!`
        : `Đã bắt đầu đợt đăng #${r.taskId} (${r.totalSelected} bài)!`
    );
    refreshStatus();
  } catch (e) {
    toast(e.message);
  }
}

document.getElementById('btn-pub-dryrun').onclick = () => triggerBatchPublish(true);
document.getElementById('btn-pub-start').onclick = () => triggerBatchPublish(false);
document.getElementById('btn-pub-stop').onclick = async () => {
  await api('/api/publish/stop', { method: 'POST' });
  toast('Đã gửi yêu cầu dừng đợt đăng.');
};

// Queue / Repost Tab
async function loadQueueJobs() {
  try {
    const jobs = await api(
      `/api/jobs?status=${encodeURIComponent(state.queueStatusFilter || 'queued')}&limit=200`
    );
    state.queueJobs = jobs || [];
    const el = document.getElementById('queue-jobs-list');
    if (!el) return;
    if (state.queueJobs.length === 0) {
      el.innerHTML =
        '<div class="card"><p class="muted">Không có bài nào trong mục này. Bạn có thể chọn bài ở tab "Kho bài & Duyệt đăng" rồi bấm "Thêm vào hàng đợi".</p></div>';
      return;
    }

    el.innerHTML = state.queueJobs
      .map((j, idx) => {
        const timeStr = j.finished_at || j.created_at;
        const timeText = timeStr ? new Date(timeStr).toLocaleString('vi-VN') : '';
        const thumbHtml =
          j.image_count > 0
            ? `<img src="/api/posts/${j.post_id}/image/0" loading="lazy" alt="img" style="width:78px; height:78px; object-fit:cover; border-radius:8px; cursor:pointer; flex-shrink:0;" onclick="openImageLightbox('/api/posts/${j.post_id}/image/0')" />`
            : '';
        const repostBadge =
          j.repost_count > 0
            ? `<span class="pill badge-muted">Đã đăng ${j.repost_count} lần</span>`
            : '';
        const errHtml = j.error_message
          ? `<div style="margin-top:6px; padding:6px 10px; background:#fef2f2; color:#b91c1c; border:1px solid #fecaca; border-radius:8px; font-size:12px;">⚠️ ${esc(j.error_message)}</div>`
          : '';
        const actionsHtml =
          j.status === 'queued'
            ? `<button class="btn btn-sm btn-primary" onclick="runQueueJobNow(${j.id}, false)">▶ Đăng ngay</button>
               <button class="btn btn-sm btn-secondary" onclick="runQueueJobNow(${j.id}, true)">🧪 Điền thử</button>
               <button class="btn btn-sm btn-danger" onclick="deleteQueueJob(${j.id})">✕ Bỏ khỏi hàng đợi</button>`
            : `<button class="btn btn-sm btn-secondary" onclick="requeueJob(${j.id})">🔁 Đưa lại vào hàng đợi</button>
               <button class="btn btn-sm btn-primary" onclick="repostQueueJobNow(${j.id})">▶ Đăng lại ngay</button>
               <button class="btn btn-sm btn-danger" onclick="deleteQueueJob(${j.id})">✕ Xóa</button>`;

        return `
          <div class="card post-card">
            <div class="post-meta">
              <div class="btn-row">
                ${j.status === 'queued' ? `<span class="pill badge-muted">#${idx + 1}</span>` : ''}
                <strong>Bài #${j.post_id}</strong>
                <span class="pill badge-blue">→ ${esc(j.destination_name || 'Đích #' + j.destination_id)}</span>
                ${statusBadge(j.status)}
                ${repostBadge}
                <span class="muted" style="font-size:12px;">${esc(timeText)}</span>
              </div>
              <div class="btn-row">${actionsHtml}</div>
            </div>
            <div style="display:flex; gap:12px; align-items:flex-start;">
              ${thumbHtml}
              <div style="flex:1; min-width:0;">
                <div style="white-space:pre-wrap; font-size:13px; line-height:1.45; max-height:110px; overflow:auto; background:#f8fafc; padding:8px 10px; border-radius:8px; border:1px solid var(--border);">${esc(j.final_text)}</div>
                ${errHtml}
              </div>
            </div>
          </div>`;
      })
      .join('');
  } catch (e) {
    toast(e.message);
  }
}

window.runQueueJobNow = async (jobId, dryRun = false) => {
  try {
    toast(dryRun ? 'Đang mở Chrome điền thử...' : 'Đang mở Chrome đăng bài...');
    await api(`/api/jobs/${jobId}/run`, {
      method: 'POST',
      body: JSON.stringify({ dryRun }),
    });
    await loadQueueJobs();
    refreshStatus();
  } catch (e) {
    toast(e.message);
  }
};

window.requeueJob = async (jobId) => {
  try {
    await api(`/api/jobs/${jobId}/retry`, { method: 'POST' });
    await loadQueueJobs();
    refreshStatus();
    toast('Đã đưa bài lại vào hàng đợi.');
  } catch (e) {
    toast(e.message);
  }
};

window.repostQueueJobNow = async (jobId) => {
  try {
    toast('Đang đưa lại vào hàng đợi và mở Chrome đăng...');
    await api(`/api/jobs/${jobId}/retry`, { method: 'POST' });
    await api(`/api/jobs/${jobId}/run`, {
      method: 'POST',
      body: JSON.stringify({ dryRun: false }),
    });
    await loadQueueJobs();
    refreshStatus();
  } catch (e) {
    toast(e.message);
  }
};

window.deleteQueueJob = async (jobId) => {
  try {
    await api(`/api/jobs/${jobId}`, { method: 'DELETE' });
    await loadQueueJobs();
    refreshStatus();
    toast('Đã xóa khỏi danh sách.');
  } catch (e) {
    toast(e.message);
  }
};

document.querySelectorAll('#queue-filter-pills .pill-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document
      .querySelectorAll('#queue-filter-pills .pill-btn')
      .forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.queueStatusFilter = btn.dataset.queueStatus || 'queued';
    loadQueueJobs();
  });
});

async function openRunQueueModal() {
  if (!state.accounts.length) await loadAccounts();
  if (!state.destinations.length) await loadSourcesAndDests();
  const queued = await api('/api/jobs?status=queued&limit=200');
  if (!queued || queued.length === 0) {
    return toast('Hàng đợi đang trống! Hãy thêm bài vào hàng đợi trước.');
  }

  const accMap = new Map(state.accounts.map((a) => [a.id, a]));
  const profileAccIds = new Set(
    state.destinations.filter((d) => d.type === 'profile').map((d) => d.account_id)
  );

  const destChecksHtml = state.destinations.map((d, idx) => {
    const acc = accMap.get(d.account_id);
    const accLabel = acc ? `${acc.name}${acc.status === 'logged_in' ? '' : ' (chưa đăng nhập)'}` : `#${d.account_id}`;
    return `<label class="switch-label" style="font-size:12.5px;"><input type="checkbox" class="rq-target-cb" data-kind="dest" value="${d.id}" ${idx === 0 ? 'checked' : ''} /><span>👤 ${esc(d.name)} (${esc(accLabel)})</span></label>`;
  });

  const extraAccChecksHtml = state.accounts
    .filter((a) => !profileAccIds.has(a.id))
    .map((a) => `<label class="switch-label" style="font-size:12.5px;"><input type="checkbox" class="rq-target-cb" data-kind="acc" value="${a.id}" /><span>👤 ${esc(a.name)} (Profile Chrome${a.status === 'logged_in' ? '' : ' — chưa đăng nhập'})</span></label>`);

  const targetChecksHtml = [...destChecksHtml, ...extraAccChecksHtml].join('');
  const allGroups = fetchedGroupsCache.length > 0 ? fetchedGroupsCache : [];

  openModal(
    `🚀 Cấu hình & Chạy hàng đợi (${queued.length} bài đang chờ)`,
    `<form id="form-run-queue">
      <div class="form-group">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
          <label style="margin:0;">Chọn tài khoản / đích đăng (có thể tick nhiều nick)</label>
          <div class="btn-row">
            <button type="button" class="btn btn-sm btn-ghost" id="rq-targets-all">Chọn hết nick</button>
            <button type="button" class="btn btn-sm btn-ghost" id="rq-targets-none">Bỏ chọn</button>
          </div>
        </div>
        <div id="rq-targets-list" style="display:flex; flex-direction:column; gap:6px; padding:8px 10px; border:1px solid var(--border); border-radius:10px; max-height:130px; overflow:auto;">${targetChecksHtml}</div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Chế độ chạy các tài khoản</label>
          <select class="select" id="rq-concurrency-mode">
            <option value="round_robin" ${state.settings.task_concurrency_mode === 'round_robin' ? 'selected' : ''}>Luân phiên từng nick (1 → nghỉ → 2 → nghỉ → 3, mở sẵn Chrome lướt FB)</option>
            <option value="parallel_by_account" ${!state.settings.task_concurrency_mode || state.settings.task_concurrency_mode === 'parallel_by_account' ? 'selected' : ''}>Song song các tài khoản</option>
            <option value="sequential" ${state.settings.task_concurrency_mode === 'sequential' ? 'selected' : ''}>Nối tiếp từng tài khoản (hết nick 1 mới tới nick 2)</option>
          </select>
        </div>
        <div class="form-group">
          <label>Số tài khoản song song tối đa</label>
          <input type="number" class="input" id="rq-max-parallel" min="1" max="5" value="${esc(state.settings.max_parallel_accounts || 2)}" />
        </div>
      </div>
      <div class="three-col">
        <div class="form-group">
          <label>Số bài mỗi tài khoản (0 = chia đều)</label>
          <input type="number" class="input" id="rq-max-posts" min="0" max="${queued.length}" value="0" />
        </div>
        <div class="form-group">
          <label>Delay thao tác (giây)</label>
          <input type="number" class="input" id="rq-action-delay" step="0.5" min="0.5" value="${esc(state.settings.post_action_delay_sec || 6)}" />
        </div>
        <div class="form-group">
          <label>Nghỉ giữa các bài (giây)</label>
          <input type="number" class="input" id="rq-between-delay" min="5" value="${esc(state.settings.delay_between_posts_sec || 45)}" />
        </div>
      </div>
      <div class="form-group">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
          <label style="margin:0;">Nhóm chia sẻ chéo</label>
          <div class="btn-row">
            <input type="text" class="input" id="rq-group-filter" style="width:160px; padding:4px 8px; font-size:12px;" placeholder="Tìm nhanh nhóm..." />
            <button type="button" class="btn btn-sm btn-secondary" id="btn-rq-scan-groups">🔍 Quét nhóm nick đang chọn</button>
            <button type="button" class="btn btn-sm btn-ghost" id="rq-groups-all">Chọn hết</button>
            <button type="button" class="btn btn-sm btn-ghost" id="rq-groups-none">Bỏ chọn hết</button>
          </div>
        </div>
        <div id="rq-groups-list" style="max-height:190px; overflow:auto; border:1px solid var(--border); border-radius:10px; padding:8px 10px; display:grid; grid-template-columns:1fr 1fr; gap:6px;"></div>
      </div>
      <div class="form-group" style="margin-top:8px;">
        <label class="switch-label">
          <input type="checkbox" id="rq-idle-browse" ${state.settings.idle_browse_enabled !== '0' ? 'checked' : ''} />
          <span>Giữ Chrome mở & tự lướt News Feed đọc bài trong lúc nghỉ giữa 2 bài</span>
        </label>
      </div>
      <div class="btn-row" style="justify-content:flex-end; margin-top:14px;">
        <button type="button" class="btn btn-secondary" id="btn-rq-dryrun">🧪 Điền thử 1 bài (không bấm Đăng)</button>
        <button type="submit" class="btn btn-primary" id="btn-rq-start">🚀 Bắt đầu chạy hàng đợi</button>
      </div>
    </form>`
  );

  const getRqGroupItems = () => {
    const checkedTargets = Array.from(document.querySelectorAll('.rq-target-cb:checked'));
    const byName = new Map();
    for (const c of checkedTargets) {
      let accId = null;
      if (c.dataset.kind === 'dest') {
        const d = state.destinations.find((x) => x.id === Number(c.value));
        accId = d ? d.account_id : null;
      } else {
        accId = Number(c.value);
      }
      const acc = accId ? state.accounts.find((a) => a.id === accId) : null;
      if (acc && Array.isArray(acc.scanned_groups)) {
        for (const g of acc.scanned_groups) {
          if (g && g.name && !byName.has(g.name)) {
            byName.set(g.name, g);
          }
        }
      }
    }
    if (byName.size > 0) {
      return Array.from(byName.values()).sort(
        (a, b) => (b.member_count || 0) - (a.member_count || 0)
      );
    }
    return allGroups.map((g) => ({
      name: g,
      member_count: null,
      member_count_text: '',
    }));
  };

  const renderRqGroups = () => {
    const firstChecked = document.querySelector('.rq-target-cb:checked');
    let selectedSet = new Set();
    if (firstChecked && firstChecked.dataset.kind === 'dest') {
      const d = state.destinations.find((x) => x.id === Number(firstChecked.value));
      if (d && Array.isArray(d.share_groups)) {
        selectedSet = new Set(d.share_groups);
      }
    }
    const filter = (document.getElementById('rq-group-filter')?.value || '')
      .trim()
      .toLowerCase();
    const listEl = document.getElementById('rq-groups-list');
    const items = getRqGroupItems().filter(
      (g) => !filter || String(g.name).toLowerCase().includes(filter)
    );
    if (items.length === 0) {
      listEl.innerHTML = '<span class="muted">Chưa có nhóm nào. Hãy bấm "🔍 Quét nhóm nick đang chọn".</span>';
      return;
    }
    listEl.innerHTML = items
      .map((g) => {
        const tvBadge = g.member_count
          ? ` <span class="muted" style="font-size:11px;">(👥 ${g.member_count >= 1000 ? `${(g.member_count / 1000).toFixed(1).replace(/\.0$/, '')}K` : g.member_count} TV)</span>`
          : '';
        return `<label class="switch-label" style="font-size:12.5px;"><input type="checkbox" class="rq-group-cb" value="${esc(g.name)}" ${selectedSet.has(g.name) ? 'checked' : ''} /><span>${esc(g.name)}${tvBadge}</span></label>`;
      })
      .join('');
  };

  renderRqGroups();
  document.getElementById('rq-group-filter').oninput = renderRqGroups;
  document.querySelectorAll('.rq-target-cb').forEach((cb) => {
    cb.onchange = renderRqGroups;
  });
  document.getElementById('btn-rq-scan-groups').onclick = async () => {
    const firstChecked = document.querySelector('.rq-target-cb:checked');
    if (!firstChecked) return toast('Hãy tick ít nhất 1 tài khoản trước!');
    let accId = null;
    if (firstChecked.dataset.kind === 'dest') {
      const d = state.destinations.find((x) => x.id === Number(firstChecked.value));
      accId = d ? d.account_id : null;
    } else {
      accId = Number(firstChecked.value);
    }
    if (!accId) return toast('Không tìm thấy tài khoản Chrome.');
    try {
      toast('Đang mở Chrome quét toàn bộ nhóm & số thành viên...');
      const res = await api(`/api/accounts/${accId}/fetch-groups`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'scan' }),
      });
      await loadAccounts();
      renderRqGroups();
      toast(`Đã quét ${res.total || (res.groups || []).length} nhóm!`);
    } catch (e) {
      toast(e.message);
    }
  };
  document.getElementById('rq-targets-all').onclick = () => {
    document.querySelectorAll('.rq-target-cb').forEach((c) => (c.checked = true));
    renderRqGroups();
  };
  document.getElementById('rq-targets-none').onclick = () => {
    document.querySelectorAll('.rq-target-cb').forEach((c) => (c.checked = false));
    renderRqGroups();
  };
  document.getElementById('rq-groups-all').onclick = () => {
    document.querySelectorAll('.rq-group-cb').forEach((c) => (c.checked = true));
  };
  document.getElementById('rq-groups-none').onclick = () => {
    document.querySelectorAll('.rq-group-cb').forEach((c) => (c.checked = false));
  };

  const submitQueueRun = async (dryRun) => {
    const targets = Array.from(document.querySelectorAll('.rq-target-cb:checked')).map((c) =>
      c.dataset.kind === 'dest'
        ? { destination_id: Number(c.value) }
        : { account_id: Number(c.value) }
    );
    if (targets.length === 0) {
      return toast('Hãy chọn ít nhất 1 tài khoản / đích đăng!');
    }
    const shareGroups = Array.from(document.querySelectorAll('.rq-group-cb:checked')).map((c) => c.value);
    const payload = {
      targets,
      concurrency_mode: document.getElementById('rq-concurrency-mode').value,
      max_parallel: Number(document.getElementById('rq-max-parallel').value) || 2,
      max_posts: Number(document.getElementById('rq-max-posts').value) || 0,
      action_delay_sec: Number(document.getElementById('rq-action-delay').value) || 6,
      delay_between_posts_sec: Number(document.getElementById('rq-between-delay').value) || 45,
      share_groups: shareGroups,
      idle_browse: document.getElementById('rq-idle-browse').checked,
      dry_run: dryRun,
    };

    try {
      const r = await api('/api/jobs/run-queue', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeModal();
      await loadSourcesAndDests();
      refreshStatus();
      toast(
        dryRun
          ? 'Đang mở Chrome điền thử 1 bài...'
          : r.status === 'queued'
          ? `Đã xếp hàng đợi tác vụ #${r.taskId} (${r.totalSelected} bài) — sẽ tự chạy khi tới lượt!`
          : `Đã bắt đầu chạy hàng đợi #${r.taskId} (${r.totalSelected} bài)!`
      );
    } catch (e) {
      toast(e.message);
    }
  };

  document.getElementById('btn-rq-dryrun').onclick = () => submitQueueRun(true);
  document.getElementById('form-run-queue').onsubmit = (e) => {
    e.preventDefault();
    submitQueueRun(false);
  };
}

document.getElementById('btn-queue-run').onclick = () => openRunQueueModal();

document.getElementById('btn-queue-shuffle').onclick = async () => {
  try {
    const r = await api('/api/jobs/shuffle', { method: 'POST' });
    state.queueStatusFilter = 'queued';
    document
      .querySelectorAll('#queue-filter-pills .pill-btn')
      .forEach((b) => b.classList.toggle('active', b.dataset.queueStatus === 'queued'));
    await loadQueueJobs();
    toast(
      r.shuffledCount < 2
        ? 'Cần ít nhất 2 bài đang chờ để tráo thứ tự.'
        : `🔀 Đã tráo ngẫu nhiên thứ tự ${r.shuffledCount} bài đang chờ!`
    );
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-queue-stop').onclick = async () => {
  await api('/api/publish/stop', { method: 'POST' });
  toast('Đã gửi yêu cầu dừng hàng đợi.');
};

document.getElementById('btn-queue-clear').onclick = async () => {
  if (!confirm('Xóa toàn bộ bài đang chờ trong hàng đợi?')) return;
  try {
    const r = await api('/api/jobs?status=queued', { method: 'DELETE' });
    await loadQueueJobs();
    refreshStatus();
    toast(`Đã xóa ${r.deleted || 0} bài khỏi hàng đợi.`);
  } catch (e) {
    toast(e.message);
  }
};

document.getElementById('btn-queue-refresh').onclick = () => loadQueueJobs();

// Init
(async function init() {
  await Promise.all([
    loadAccounts(),
    loadSourcesAndDests(),
    loadSettings(),
    refreshStatus(),
    refreshLogs(),
  ]);
  await loadPosts(true);
  loadQueueJobs();
  syncPublishTab();
  setInterval(() => {
    refreshStatus();
    refreshLogs();
  }, 2000);
})();


// ===== DAILY VIDEO SCHEDULER (TIKTOK + FB REELS) =====
let videoStatusFilter = 'queued';

function toLocalDatetimeInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getVideoConfigPayload(recalculate = false) {
  const s1 = (document.getElementById('video-slot-1')?.value || '11:30').trim();
  const s2 = (document.getElementById('video-slot-2')?.value || '20:00').trim();
  const slots = [s1, s2].filter(Boolean).join(',') || '11:30,20:00';
  const pageUrls = String(document.getElementById('video-fb-page-urls')?.value || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const spreadPageUrls = String(document.getElementById('video-spread-page-urls')?.value || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    enabled: Boolean(document.getElementById('video-schedule-enabled')?.checked),
    account_id: document.getElementById('video-account-id')?.value || '',
    slots,
    jitter_min: Number(document.getElementById('video-jitter-min')?.value) || 0,
    post_tiktok: Boolean(document.getElementById('video-post-tiktok')?.checked),
    post_fb_profile: Boolean(document.getElementById('video-post-fb-profile')?.checked),
    post_youtube: Boolean(document.getElementById('video-post-youtube')?.checked),
    fb_page_urls: pageUrls,
    spread_page_urls: spreadPageUrls,
    folder: String(document.getElementById('video-folder-path')?.value || '').trim(),
    default_hashtags: String(document.getElementById('video-default-hashtags')?.value || '').trim(),
    recalculate,
  };
}

function videoTargetPill(label, st) {
  if (st === 'success') return `<span class="pill badge-success">${esc(label)}: Xong</span>`;
  if (st === 'paused_auth') return `<span class="pill badge-danger">${esc(label)}: Chờ xác minh</span>`;
  if (st === 'failed') return `<span class="pill badge-danger">${esc(label)}: Lỗi</span>`;
  return `<span class="pill badge-muted">${esc(label)}: Chờ</span>`;
}

async function loadVideos() {
  try {
    const data = await api(`/api/videos?status=${encodeURIComponent(videoStatusFilter)}`);
    const cfg = data.config || {};
    const accSel = document.getElementById('video-account-id');
    if (accSel) {
      accSel.innerHTML = (data.accounts || [])
        .map((a) => `<option value="${a.id}">${esc(a.name)} (#${a.id})</option>`)
        .join('');
      if (cfg.account_id) accSel.value = cfg.account_id;
    }

    const enabledEl = document.getElementById('video-schedule-enabled');
    if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);

    const slotParts = String(cfg.slots || '11:30,20:00').split(',').map((s) => s.trim()).filter(Boolean);
    const s1El = document.getElementById('video-slot-1');
    const s2El = document.getElementById('video-slot-2');
    if (s1El) s1El.value = slotParts[0] || '11:30';
    if (s2El) s2El.value = slotParts[1] || '20:00';

    const jitterEl = document.getElementById('video-jitter-min');
    if (jitterEl) jitterEl.value = String(cfg.jitter_min ?? 0);

    const ttEl = document.getElementById('video-post-tiktok');
    if (ttEl) ttEl.checked = cfg.post_tiktok !== false;
    const fbEl = document.getElementById('video-post-fb-profile');
    if (fbEl) fbEl.checked = cfg.post_fb_profile !== false;
    const ytEl = document.getElementById('video-post-youtube');
    if (ytEl) ytEl.checked = cfg.post_youtube !== false;

    const pagesEl = document.getElementById('video-fb-page-urls');
    if (pagesEl) pagesEl.value = (cfg.fb_page_urls || []).join('\n');

    const spreadPagesEl = document.getElementById('video-spread-page-urls');
    if (spreadPagesEl) spreadPagesEl.value = (cfg.spread_page_urls || []).join('\n');

    const quickPages = document.getElementById('video-fb-pages-quick');
    if (quickPages) {
      quickPages.innerHTML = (data.fbPages || [])
        .filter((p) => p.url)
        .map(
          (p) =>
            `<button type="button" class="btn btn-sm btn-ghost" onclick="addVideoFbPageUrl('${esc(p.url)}')">+ ${esc(p.name)}</button>`
        )
        .join('');
    }
    const quickSpreadPages = document.getElementById('video-spread-pages-quick');
    if (quickSpreadPages) {
      quickSpreadPages.innerHTML = (data.fbPages || [])
        .filter((p) => p.url)
        .map(
          (p) =>
            `<button type="button" class="btn btn-sm btn-ghost" onclick="addVideoSpreadPageUrl('${esc(p.url)}')">+ ${esc(p.name)}</button>`
        )
        .join('');
    }

    const folderEl = document.getElementById('video-folder-path');
    if (folderEl) folderEl.value = cfg.folder || '';
    const tagsEl = document.getElementById('video-default-hashtags');
    if (tagsEl) tagsEl.value = cfg.default_hashtags || '';

    const ffPill = document.getElementById('video-ffmpeg-status');
    if (ffPill) {
      ffPill.className = data.ffmpegAvailable ? 'pill badge-success' : 'pill badge-danger';
      ffPill.textContent = data.ffmpegAvailable ? '✅ FFmpeg sẵn sàng' : '⚠️ Thiếu FFmpeg';
    }
    const spreadBox = document.getElementById('video-spread-accounts-box');
    if (spreadBox) {
      const selectedSpread = new Set((cfg.spread_account_ids || []).map(Number));
      const primaryId = Number(cfg.account_id);
      const others = (data.accounts || []).filter((a) => a.id !== primaryId);
      spreadBox.innerHTML =
        others.length > 0
          ? others
              .map(
                (a) =>
                  `<label class="switch-label"><input type="checkbox" class="video-spread-acc-cb" value="${a.id}" ${selectedSpread.has(a.id) ? 'checked' : ''} /><span>${esc(a.name)} (#${a.id})</span></label>`
              )
              .join('')
          : '<span class="muted" style="font-size:12px;">Chưa có tài khoản phụ nào khác.</span>';
    }
    const gapEl = document.getElementById('video-spread-gap-days');
    if (gapEl) gapEl.value = String(cfg.spread_gap_days || 3);
    const capModeEl = document.getElementById('video-spread-caption-mode');
    if (capModeEl) capModeEl.value = cfg.spread_caption_mode || 'auto';
    const useFfEl = document.getElementById('video-spread-use-ffmpeg');
    if (useFfEl) useFfEl.checked = cfg.spread_use_ffmpeg !== false;

    window._cachedVideoItems = data.items || [];
    updateVideoChannelFilterOptions(window._cachedVideoItems);
    renderVideosView();
  } catch (err) {
    toast(err.message);
  }
}

let activeVideoSubtab = 'list';
function switchVideoSubtab(subtab) {
  activeVideoSubtab = subtab || 'list';
  document.querySelectorAll('#video-subtabs .pill-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.videoSubtab === activeVideoSubtab);
  });
  document.getElementById('video-panel-list')?.classList.toggle('hidden', activeVideoSubtab !== 'list');
  document.getElementById('video-panel-calendar')?.classList.toggle('hidden', activeVideoSubtab !== 'calendar');
  document.getElementById('video-panel-settings')?.classList.toggle('hidden', activeVideoSubtab !== 'settings');
  if (activeVideoSubtab !== 'settings') {
    renderVideosView();
  }
}

document.querySelectorAll('#video-subtabs .pill-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchVideoSubtab(btn.dataset.videoSubtab));
});

function getPageSlug(url) {
  const s = String(url || '').replace(/\/+$/, '');
  return s.split('/').pop() || s;
}

function formatShortDateTime(iso) {
  if (!iso) return 'Chưa hẹn';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Chưa hẹn';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatLocalDayKey(iso) {
  if (!iso) return 'Chưa hẹn giờ';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Chưa hẹn giờ';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function updateVideoChannelFilterOptions(items) {
  const sel = document.getElementById('video-channel-filter');
  if (!sel) return;
  const cur = sel.value || 'all';
  const slugs = new Set();
  for (const v of items) {
    for (const u of v.fb_page_urls || []) {
      slugs.add(u);
    }
  }
  const opts = [
    '<option value="all">Tất cả kênh</option>',
    '<option value="primary">Chỉ Video gốc (Ngày 1)</option>',
    ...Array.from(slugs).map((u) => `<option value="page:${esc(u)}">📄 ${esc(getPageSlug(u))}</option>`),
  ];
  sel.innerHTML = opts.join('');
  if (Array.from(sel.options).some((o) => o.value === cur)) {
    sel.value = cur;
  }
}

document.getElementById('video-channel-filter')?.addEventListener('change', () => renderVideosView());

function getFilteredVideoItems() {
  const items = window._cachedVideoItems || [];
  const ch = document.getElementById('video-channel-filter')?.value || 'all';
  if (ch === 'all') return items;
  if (ch === 'primary') return items.filter((v) => !v.source_video_id);
  if (ch.startsWith('page:')) {
    const target = ch.slice(5);
    return items.filter((v) => (v.fb_page_urls || []).includes(target));
  }
  return items;
}

function renderVideosView() {
  const filtered = getFilteredVideoItems();
  if (activeVideoSubtab === 'calendar') {
    renderVideosCalendar(filtered);
  } else {
    renderVideosList(filtered);
  }
}

window.addVideoFbPageUrl = (url) => {
  const el = document.getElementById('video-fb-page-urls');
  if (!el) return;
  const lines = el.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.includes(url)) {
    lines.push(url);
    el.value = lines.join('\n');
  }
};

window.addVideoSpreadPageUrl = (url) => {
  const el = document.getElementById('video-spread-page-urls');
  if (!el) return;
  const lines = el.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.includes(url)) {
    lines.push(url);
    el.value = lines.join('\n');
  }
};

function buildScheduleRowBadges(v) {
  const parts = [];
  if (!v.source_video_id) {
    parts.push('<span class="pill badge-blue">Ngày 1 · Gốc</span>');
  } else {
    parts.push('<span class="pill badge-muted">↳ Lịch rải</span>');
  }
  if (v.post_tiktok) parts.push(videoTargetPill('TT', v.tiktok_status));
  if (v.post_fb_profile) parts.push(videoTargetPill('FB', v.fb_profile_status));
  if (v.post_youtube) parts.push(videoTargetPill('YT', v.youtube_status));
  for (const u of v.fb_page_urls || []) {
    const st = (v.fb_pages_status || {})[u] || 'pending';
    parts.push(videoTargetPill(`📄 ${getPageSlug(u).slice(0, 22)}`, st));
  }
  if (v.is_variant) {
    parts.push('<span class="pill badge-success">🎞️ Đã đổi hash</span>');
  } else if (v.needs_variant) {
    parts.push('<span class="pill badge-muted">🎞️ Tự đổi hash</span>');
  }
  return parts.join(' ');
}

function renderVideosList(items) {
  const listEl = document.getElementById('videos-list');
  if (!listEl) return;
  if (items.length === 0) {
    listEl.innerHTML = `<div class="card muted" style="text-align:center; padding:24px;">Chưa có video nào trong mục này. Bấm tab <strong>⚙️ Cài đặt &amp; Rải kênh</strong> rồi bấm <strong>📂 Nạp thư mục Video</strong>.</div>`;
    return;
  }

  const groupsMap = new Map();
  for (const v of items) {
    const masterId = v.source_video_id || v.id;
    if (!groupsMap.has(masterId)) {
      groupsMap.set(masterId, { master: null, rows: [] });
    }
    const g = groupsMap.get(masterId);
    if (!v.source_video_id) g.master = v;
    g.rows.push(v);
  }

  const html = [];
  for (const [masterId, g] of groupsMap.entries()) {
    const rep = g.master || g.rows[0];
    g.rows.sort((a, b) => String(a.scheduled_at || '').localeCompare(String(b.scheduled_at || '')));
    const firstCaption = String(rep.caption || '').split(/\r?\n/).find((l) => l.trim()) || rep.file_name;

    const rowsHtml = g.rows
      .map((r) => {
        const errHtml = r.error_message
          ? `<div class="muted" style="color:#dc2626; font-size:11px; margin-top:3px; max-width:560px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${esc(r.error_message)}">⚠️ ${esc(r.error_message)}</div>`
          : '';
        return `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 10px; border-radius:8px; background:#f8fafc; border:1px solid #e2e8f0; flex-wrap:wrap;">
          <div style="flex:1; min-width:240px;">
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong style="font-size:12px; color:#0f172a; min-width:86px;">🕒 ${esc(formatShortDateTime(r.scheduled_at))}</strong>
              ${statusBadge(r.status)}
              ${buildScheduleRowBadges(r)}
            </div>
            ${errHtml}
          </div>
          <div class="btn-row" style="gap:4px; flex-shrink:0;">
            <button type="button" class="btn btn-sm btn-secondary" onclick="runVideoItem(${r.id}, true)" title="Điền thử (không bấm Đăng)">🧪</button>
            <button type="button" class="btn btn-sm btn-primary" onclick="runVideoItem(${r.id}, false)" title="Đăng ngay">🚀</button>
            <button type="button" class="btn btn-sm btn-secondary" onclick="openEditVideoModal(${r.id})" title="Sửa caption / giờ hẹn / đổi hash">✏️</button>
            <button type="button" class="btn btn-sm btn-danger" onclick="deleteVideoItem(${r.id})" title="Xóa lịch này">🗑️</button>
          </div>
        </div>`;
      })
      .join('');

    html.push(`
      <div class="card" style="padding:14px;">
        <div style="display:flex; gap:14px; align-items:flex-start; flex-wrap:wrap;">
          <div style="display:flex; flex-direction:column; gap:6px; width:98px; flex-shrink:0;">
            ${
              rep.has_thumbnail
                ? `<img src="/api/videos/${rep.id}/thumbnail?t=${encodeURIComponent(rep.updated_at || '')}" onclick="openImageLightbox('/api/videos/${rep.id}/thumbnail?t=${encodeURIComponent(rep.updated_at || '')}')" style="width:98px; height:130px; object-fit:cover; border-radius:8px; cursor:pointer; border:1px solid #cbd5e1;" title="Bấm xem ảnh bìa" />`
                : `<video src="/api/videos/${rep.id}/stream" preload="metadata" style="width:98px; height:130px; border-radius:8px; background:#0f172a; object-fit:cover; cursor:pointer;" onclick="openEditVideoModal(${rep.id})" title="Bấm để xem & sửa video"></video>`
            }
            <input type="file" id="vid-thumb-input-${rep.id}" accept="image/jpeg,image/png,image/webp" style="display:none;" onchange="uploadVideoThumbnail(${rep.id}, this)" />
            <button type="button" class="btn btn-sm btn-secondary" style="width:100%; font-size:11px; padding:4px 6px;" onclick="document.getElementById('vid-thumb-input-${rep.id}').click()">🖼️ Ảnh bìa</button>
            ${rep.has_thumbnail ? `<button type="button" class="btn btn-sm btn-ghost" style="width:100%; font-size:11px; color:#dc2626; padding:2px;" onclick="deleteVideoThumbnail(${rep.id})">✕ Xóa ảnh</button>` : ''}
          </div>
          <div style="flex:1; min-width:280px;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
              <div>
                <strong style="font-size:14px;">🎬 ${esc(rep.file_name)}</strong>
                <span class="pill badge-muted" style="margin-left:6px;">#${masterId} · ${g.rows.length} lượt đăng</span>
              </div>
              <span class="pill badge-muted">👤 ${esc(rep.account_name || '')}</span>
            </div>
            <div class="muted" style="font-size:12px; margin-bottom:8px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${esc(firstCaption)}</div>
            <div style="display:flex; flex-direction:column; gap:6px;">
              ${rowsHtml}
            </div>
          </div>
        </div>
      </div>`);
  }
  listEl.innerHTML = html.join('');
}

function renderVideosCalendar(items) {
  const calEl = document.getElementById('videos-calendar');
  if (!calEl) return;
  if (items.length === 0) {
    calEl.innerHTML = `<div class="card muted" style="text-align:center; padding:24px;">Chưa có lịch đăng nào.</div>`;
    return;
  }
  const sorted = [...items].sort((a, b) => String(a.scheduled_at || '').localeCompare(String(b.scheduled_at || '')));
  const byDay = new Map();
  for (const v of sorted) {
    const k = formatLocalDayKey(v.scheduled_at);
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k).push(v);
  }
  const cards = [];
  for (const [dayKey, list] of byDay.entries()) {
    let dayLabel = dayKey;
    if (dayKey !== 'Chưa hẹn giờ') {
      const d = new Date(`${dayKey}T12:00:00`);
      dayLabel = d.toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    }
    const rowsHtml = list
      .map(
        (r) => `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:7px 10px; border-radius:8px; background:#f8fafc; border:1px solid #e2e8f0; flex-wrap:wrap;">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <strong style="font-size:12px;">${esc(formatShortDateTime(r.scheduled_at).split(' ')[1] || '--:--')}</strong>
          <span style="font-size:13px; font-weight:600;">${esc(r.file_name)}</span>
          ${statusBadge(r.status)}
          ${buildScheduleRowBadges(r)}
        </div>
        <div class="btn-row" style="gap:4px;">
          <button type="button" class="btn btn-sm btn-primary" onclick="runVideoItem(${r.id}, false)">🚀</button>
          <button type="button" class="btn btn-sm btn-secondary" onclick="openEditVideoModal(${r.id})">✏️</button>
          <button type="button" class="btn btn-sm btn-danger" onclick="deleteVideoItem(${r.id})">🗑️</button>
        </div>
      </div>`
      )
      .join('');
    cards.push(`
      <div class="card" style="padding:14px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <strong style="font-size:14px;">📅 ${esc(dayLabel)}</strong>
          <span class="pill badge-blue">${list.length} lượt đăng</span>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px;">${rowsHtml}</div>
      </div>`);
  }
  calEl.innerHTML = cards.join('');
}

window.openEditVideoModal = (id) => {
  const v = (window._cachedVideoItems || []).find((x) => x.id === Number(id));
  if (!v) return;
  openModal(
    `Chỉnh sửa Video #${v.id} · ${v.file_name}`,
    `
    <div style="display:flex; gap:14px; flex-wrap:wrap; margin-bottom:12px;">
      <video src="/api/videos/${v.id}/stream" controls preload="metadata" style="width:140px; height:210px; border-radius:10px; background:#0f172a; object-fit:cover;"></video>
      <div style="flex:1; min-width:240px;">
        <div class="form-group">
          <label>Giờ hẹn đăng</label>
          <input type="datetime-local" class="input" id="modal-vid-sched" value="${esc(toLocalDatetimeInput(v.scheduled_at))}" />
        </div>
        <div class="form-group">
          <label>Nơi đăng</label>
          <div class="btn-row" style="gap:12px;">
            <label class="switch-label"><input type="checkbox" id="modal-vid-tt" ${v.post_tiktok ? 'checked' : ''} /><span>TikTok</span></label>
            <label class="switch-label"><input type="checkbox" id="modal-vid-fb" ${v.post_fb_profile ? 'checked' : ''} /><span>FB Cá nhân</span></label>
            <label class="switch-label"><input type="checkbox" id="modal-vid-yt" ${v.post_youtube ? 'checked' : ''} /><span>YouTube</span></label>
          </div>
        </div>
        <div class="form-group">
          <label>Fanpage Facebook (mỗi dòng 1 link)</label>
          <textarea class="textarea" id="modal-vid-pages" rows="2">${esc((v.fb_page_urls || []).join('\n'))}</textarea>
        </div>
      </div>
    </div>
    <div class="form-group">
      <label>Caption / Mô tả</label>
      <textarea class="textarea" id="modal-vid-cap" rows="4">${esc(v.caption || '')}</textarea>
    </div>
    <div class="btn-row" style="justify-content:space-between; flex-wrap:wrap;">
      <div class="btn-row">
        <button type="button" class="btn btn-sm btn-secondary" onclick="makeVideoVariant(${v.id})">🎞️ Đổi hash FFmpeg</button>
        <button type="button" class="btn btn-sm btn-secondary" onclick="rewriteVideoCaptionItem(${v.id})">✨ Đổi caption</button>
        ${v.status !== 'queued' ? `<button type="button" class="btn btn-sm btn-secondary" onclick="retryVideoItem(${v.id}); closeModal();">🔄 Đưa lại vào lịch</button>` : ''}
      </div>
      <button type="button" class="btn btn-primary" onclick="saveVideoModal(${v.id})">💾 Lưu thay đổi</button>
    </div>
    `
  );
};

window.saveVideoModal = async (id) => {
  try {
    const dtVal = document.getElementById('modal-vid-sched')?.value;
    const scheduledAt = dtVal ? new Date(dtVal).toISOString() : '';
    const pageUrls = String(document.getElementById('modal-vid-pages')?.value || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    await api(`/api/videos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        caption: document.getElementById('modal-vid-cap')?.value || '',
        scheduled_at: scheduledAt,
        post_tiktok: Boolean(document.getElementById('modal-vid-tt')?.checked),
        post_fb_profile: Boolean(document.getElementById('modal-vid-fb')?.checked),
        post_youtube: Boolean(document.getElementById('modal-vid-yt')?.checked),
        fb_page_urls: pageUrls,
      }),
    });
    closeModal();
    toast(`Đã lưu Video #${id}.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
};

window.saveVideoItem = async (id) => {
  try {
    const dtVal = document.getElementById(`vid-sched-${id}`)?.value;
    const scheduledAt = dtVal ? new Date(dtVal).toISOString() : '';
    await api(`/api/videos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        caption: document.getElementById(`vid-cap-${id}`)?.value || '',
        scheduled_at: scheduledAt,
        post_tiktok: Boolean(document.getElementById(`vid-tt-${id}`)?.checked),
        post_fb_profile: Boolean(document.getElementById(`vid-fb-${id}`)?.checked),
        post_youtube: Boolean(document.getElementById(`vid-yt-${id}`)?.checked),
      }),
    });
    toast(`Đã lưu Video #${id}.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
};

window.runVideoItem = async (id, dryRun) => {
  try {
    await api(`/api/videos/${id}/run`, {
      method: 'POST',
      body: JSON.stringify({ dryRun: Boolean(dryRun) }),
    });
    toast(dryRun ? `Đang mở Chrome điền thử Video #${id}...` : `Đang chạy đăng Video #${id}...`);
    refreshStatus();
  } catch (err) {
    toast(err.message);
  }
};

window.retryVideoItem = async (id) => {
  try {
    await api(`/api/videos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'queued' }),
    });
    toast(`Đã đưa Video #${id} về trạng thái Chờ đăng.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
};

window.deleteVideoItem = async (id) => {
  if (!confirm(`Xóa Video #${id} khỏi danh sách lịch? (Không xóa file gốc trên máy)`)) return;
  try {
    await api(`/api/videos/${id}`, { method: 'DELETE' });
    toast(`Đã xóa Video #${id}.`);
    loadVideos();
    refreshStatus();
  } catch (err) {
    toast(err.message);
  }
};

window.uploadVideoThumbnail = async (id, inputEl) => {
  const file = inputEl?.files?.[0];
  if (!file) return;
  try {
    const res = await fetch(`/api/videos/${id}/thumbnail`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'image/jpeg' },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Lỗi HTTP ${res.status}`);
    toast(`Đã gắn ảnh bìa cho Video #${id}.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  } finally {
    if (inputEl) inputEl.value = '';
  }
};

window.deleteVideoThumbnail = async (id) => {
  try {
    await api(`/api/videos/${id}/thumbnail`, { method: 'DELETE' });
    toast(`Đã xóa ảnh bìa của Video #${id}.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
};

window.makeVideoVariant = async (id) => {
  try {
    toast(`Đang tạo bản video khác mã hash cho Video #${id} bằng FFmpeg...`);
    const res = await api(`/api/videos/${id}/make-variant`, { method: 'POST' });
    toast(`Đã đổi hash Video #${id} (${res.originalMd5.slice(0, 8)} → ${res.variantMd5.slice(0, 8)}).`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
};

window.rewriteVideoCaptionItem = async (id) => {
  try {
    const mode = document.getElementById('video-spread-caption-mode')?.value || 'auto';
    await api(`/api/videos/${id}/rewrite-caption`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    toast(`Đã viết lại caption mới cho Video #${id}.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
};

document.getElementById('btn-video-split-pages')?.addEventListener('click', () => {
  const mainEl = document.getElementById('video-fb-page-urls');
  const spreadEl = document.getElementById('video-spread-page-urls');
  if (!mainEl || !spreadEl) return;
  const lines = mainEl.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (lines.length < 2) {
    toast('Ô Fanpage chính cần có từ 2 link trở lên mới tách được Page 2, 3 xuống.');
    return;
  }
  mainEl.value = lines[0];
  const existingSpread = spreadEl.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const merged = Array.from(new Set([...existingSpread, ...lines.slice(1)]));
  spreadEl.value = merged.join('\n');
  toast(`Đã giữ Page 1 ở trên và chuyển ${lines.length - 1} Page xuống mục Rải lệch ngày.`);
});

document.getElementById('btn-video-clear-spread')?.addEventListener('click', async () => {
  if (!confirm('Xóa toàn bộ các lịch rải phụ (chỉ giữ lại các video gốc)?')) return;
  try {
    const res = await api('/api/videos/clear-spread', { method: 'POST' });
    toast(`Đã xóa ${res.deleted} lịch rải phụ.`);
    loadVideos();
    refreshStatus();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('btn-video-spread')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-video-spread');
  if (btn && btn.disabled) return;
  try {
    const targetIds = Array.from(document.querySelectorAll('.video-spread-acc-cb:checked')).map((el) =>
      Number(el.value)
    );
    const targetPageUrls = String(document.getElementById('video-spread-page-urls')?.value || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (targetIds.length === 0 && targetPageUrls.length === 0) {
      toast('Vui lòng nhập ít nhất 1 link Fanpage phụ hoặc chọn 1 tài khoản Chrome phụ.');
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Đang rải lịch...';
    }
    const gapDays = Number(document.getElementById('video-spread-gap-days')?.value) || 3;
    const captionMode = document.getElementById('video-spread-caption-mode')?.value || 'auto';
    const useFfmpeg = Boolean(document.getElementById('video-spread-use-ffmpeg')?.checked);
    const res = await api('/api/videos/spread-accounts', {
      method: 'POST',
      body: JSON.stringify({
        target_account_ids: targetIds,
        target_page_urls: targetPageUrls,
        gap_days: gapDays,
        caption_mode: captionMode,
        use_ffmpeg: useFfmpeg,
      }),
    });
    toast(`Đã rải ${res.createdCount} lịch đăng lệch ${res.gapDays} ngày (bỏ qua ${res.skippedCount} trùng).`);
    loadVideos();
    refreshStatus();
    switchVideoSubtab('list');
  } catch (err) {
    toast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🔀 Rải lịch lệch ngày (Page / Nick phụ)';
    }
  }
});

document.getElementById('video-schedule-enabled')?.addEventListener('change', async () => {
  try {
    await api('/api/videos/config', {
      method: 'PUT',
      body: JSON.stringify(getVideoConfigPayload(false)),
    });
    toast(
      document.getElementById('video-schedule-enabled').checked
        ? 'Đã BẬT tự động đăng video theo lịch.'
        : 'Đã TẮT tự động đăng video theo lịch.'
    );
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('btn-video-save-config')?.addEventListener('click', async () => {
  try {
    await api('/api/videos/config', {
      method: 'PUT',
      body: JSON.stringify(getVideoConfigPayload(false)),
    });
    toast('Đã lưu cấu hình lịch Video.');
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('btn-video-recalc')?.addEventListener('click', async () => {
  try {
    const res = await api('/api/videos/config', {
      method: 'PUT',
      body: JSON.stringify(getVideoConfigPayload(true)),
    });
    toast(`Đã chia lại lịch (${res.slots}) cho ${res.recalculatedCount} video đang chờ.`);
    loadVideos();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('btn-video-scan-folder')?.addEventListener('click', async () => {
  try {
    const cfg = getVideoConfigPayload(false);
    if (!cfg.folder) {
      toast('Vui lòng nhập đường dẫn thư mục chứa video trước.');
      return;
    }
    const res = await api('/api/videos/scan-folder', {
      method: 'POST',
      body: JSON.stringify({
        folder_path: cfg.folder,
        account_id: cfg.account_id,
        slots: cfg.slots,
        jitter_min: cfg.jitter_min,
        post_tiktok: cfg.post_tiktok,
        post_fb_profile: cfg.post_fb_profile,
        post_youtube: cfg.post_youtube,
        fb_page_urls: cfg.fb_page_urls,
        default_hashtags: cfg.default_hashtags,
      }),
    });
    toast(`Đã nạp ${res.importedCount} video mới (bỏ qua ${res.skippedCount} trùng).`);
    loadVideos();
    refreshStatus();
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('btn-video-tiktok-login')?.addEventListener('click', async () => {
  try {
    const accountId = document.getElementById('video-account-id')?.value;
    const res = await api('/api/videos/open-tiktok-login', {
      method: 'POST',
      body: JSON.stringify({ account_id: accountId }),
    });
    toast(
      res.authState === 'logged_in'
        ? 'TikTok đã đăng nhập sẵn trên Chrome này!'
        : 'Đã mở TikTok Studio trên Chrome — hãy đăng nhập thủ công.'
    );
  } catch (err) {
    toast(err.message);
  }
});

document.getElementById('btn-video-youtube-login')?.addEventListener('click', async () => {
  try {
    const accountId = document.getElementById('video-account-id')?.value;
    const res = await api('/api/videos/open-youtube-login', {
      method: 'POST',
      body: JSON.stringify({ account_id: accountId }),
    });
    toast(
      res.authState === 'logged_in'
        ? 'YouTube Studio đã đăng nhập sẵn trên Chrome này!'
        : 'Đã mở YouTube Studio trên Chrome — hãy đăng nhập thủ công.'
    );
  } catch (err) {
    toast(err.message);
  }
});

document.querySelectorAll('#video-filter-pills .pill-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    videoStatusFilter = btn.dataset.videoStatus || 'queued';
    document
      .querySelectorAll('#video-filter-pills .pill-btn')
      .forEach((b) => b.classList.toggle('active', b === btn));
    loadVideos();
  });
});
