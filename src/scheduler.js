const db = require('./db');
const scraper = require('./scraper');
const poster = require('./poster');
const rewriter = require('./rewriter');
const browserManager = require('./browserManager');
const notifier = require('./notifier');
const videoPoster = require('./videoPoster');

let nextTaskId = 1;
const tasks = [];
const reservedJobIds = new Set();
let lastTickAt = null;
let timer = null;

function getConcurrencyConfig() {
  const settings = db.getAllSettings();
  const mode =
    settings.task_concurrency_mode === 'sequential'
      ? 'sequential'
      : 'parallel_by_account';
  const maxParallel = Math.min(
    5,
    Math.max(1, Number(settings.max_parallel_accounts) || 2)
  );
  const effectiveLimit = mode === 'sequential' ? 1 : maxParallel;
  return { mode, maxParallel, effectiveLimit };
}

function formatPublicTask(t) {
  return {
    id: t.id,
    dbId: t.dbId || null,
    taskKey: t.taskKey || '',
    type: t.type,
    label: t.label,
    accountId: t.accountId,
    status: t.status,
    progress: t.progress,
    cancelRequested: t.cancelRequested,
    pauseRequested: t.pauseRequested,
    createdAt: t.createdAt,
    startedAt: t.startedAt,
    finishedAt: t.finishedAt,
    error: t.error,
  };
}

function syncTaskToDb(task, extra = {}) {
  if (!task.dbId) return;
  try {
    db.updateTaskRun(task.dbId, {
      status: task.status,
      progress: task.progress,
      error_message: task.error || '',
      started_at: task.startedAt,
      finished_at: task.finishedAt,
      ...extra,
    });
  } catch {
    // ignore db sync error
  }
}

function isAuthFailure(resOrErr) {
  if (!resOrErr) return false;
  if (resOrErr.status === 'paused_checkpoint') return true;
  const msg = String(resOrErr.message || resOrErr || '');
  return /checkpoint|xác minh|chưa đăng nhập|not_logged_in|mất phiên|bị khóa|suspended/i.test(
    msg
  );
}

function pauseAccountTasksForAuth(accountId, reason) {
  const accId = Number(accountId);
  const msg =
    reason ||
    'Tài khoản Facebook gặp checkpoint/xác minh hoặc mất phiên. Vui lòng xử lý trên Chrome trước khi tiếp tục.';
  for (const t of tasks) {
    if (
      t.accountId === accId &&
      (t.status === 'queued' || t.status === 'running')
    ) {
      t.status = 'paused_auth';
      t.error = msg;
      t.progress = '🔐 Chờ bạn xử lý xác minh / đăng nhập Facebook';
      syncTaskToDb(t);
    }
  }
  notifier.notifyWindows({
    title: 'FB Repost Studio — Cần xử lý Facebook',
    message: msg,
    level: 'warn',
  });
}

function trimFinishedTasks() {
  const finished = tasks.filter(
    (t) => t.status === 'done' || t.status === 'failed' || t.status === 'cancelled'
  );
  if (finished.length <= 15) return;
  const toRemove = new Set(finished.slice(0, finished.length - 15).map((t) => t.id));
  for (let i = tasks.length - 1; i >= 0; i--) {
    if (toRemove.has(tasks[i].id)) tasks.splice(i, 1);
  }
}

function pumpTasks() {
  const { mode, effectiveLimit } = getConcurrencyConfig();
  const running = tasks.filter((t) => t.status === 'running');
  const runningAccIds = new Set(
    running.map((t) => t.accountId).filter(Boolean)
  );
  const queued = tasks.filter((t) => t.status === 'queued');

  for (const task of queued) {
    if (running.length >= effectiveLimit) break;
    if (
      mode === 'parallel_by_account' &&
      task.accountId &&
      runningAccIds.has(task.accountId)
    ) {
      continue;
    }

    task.status = 'running';
    task.startedAt = task.startedAt || new Date().toISOString();
    task.progress = task.label;
    syncTaskToDb(task);
    running.push(task);
    if (task.accountId) runningAccIds.add(task.accountId);

    const ctx = {
      setProgress: (msg) => {
        task.progress = msg;
        syncTaskToDb(task);
      },
      updatePayload: (nextPayload) => {
        task.payload = nextPayload;
        syncTaskToDb(task, { payload: nextPayload });
      },
      isCancelled: () => task.cancelRequested,
      isPauseRequested: () => task.pauseRequested,
      isStopOrPause: () => task.cancelRequested || task.pauseRequested,
    };

    Promise.resolve()
      .then(() => task._fn(ctx))
      .then((res) => {
        if (task.status === 'paused_auth' || res?.pausedAuth) {
          task.status = 'paused_auth';
          task.error = res?.message || task.error || 'Cần xử lý xác minh Facebook.';
          task.progress = '🔐 Chờ bạn xử lý xác minh / đăng nhập Facebook';
          syncTaskToDb(task);
          return;
        }
        if (task.pauseRequested || res?.paused) {
          task.status = 'paused';
          task.pauseRequested = false;
          task.progress = '⏸️ Đã tạm dừng (bấm Tiếp tục để chạy)';
          syncTaskToDb(task);
          return;
        }
        task.status = task.cancelRequested ? 'cancelled' : 'done';
        task.finishedAt = new Date().toISOString();
        syncTaskToDb(task);
        task._resolve(res);
      })
      .catch((err) => {
        if (isAuthFailure(err) && task.accountId) {
          pauseAccountTasksForAuth(task.accountId, err.message);
          return;
        }
        task.status = task.cancelRequested ? 'cancelled' : 'failed';
        task.error = err?.message || String(err);
        task.finishedAt = new Date().toISOString();
        syncTaskToDb(task);
        if (task.status === 'failed') {
          notifier.notifyWindows({
            title: 'FB Repost Studio — Tác vụ lỗi',
            message: `${task.label}: ${task.error}`,
            level: 'error',
          });
        }
        task._reject(err);
      })
      .finally(() => {
        trimFinishedTasks();
        setImmediate(pumpTasks);
      });
  }
}

function enqueueTask({
  taskKey = '',
  type,
  label,
  accountId = null,
  payload = null,
  persist = false,
  existingDbId = null,
  initialStatus = 'queued',
  initialError = '',
  onCancel = null,
  fn,
}) {
  if (taskKey) {
    const activeMem = tasks.find(
      (t) =>
        t.taskKey === taskKey &&
        ['queued', 'running', 'paused', 'paused_auth'].includes(t.status)
    );
    if (activeMem) {
      return {
        duplicate: true,
        task: formatPublicTask(activeMem),
        promise: Promise.resolve({ duplicate: true, taskId: activeMem.id }),
      };
    }
    if (persist) {
      const activeDb = db.findActiveTaskRunByKey(taskKey);
      if (activeDb && activeDb.id !== existingDbId) {
        return {
          duplicate: true,
          task: {
            id: activeDb.id,
            dbId: activeDb.id,
            taskKey: activeDb.task_key,
            type: activeDb.type,
            label: activeDb.label,
            status: activeDb.status,
          },
          promise: Promise.resolve({ duplicate: true, taskId: activeDb.id }),
        };
      }
    }
  }

  let resolveFn;
  let rejectFn;
  const promise = new Promise((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });

  let dbId = existingDbId || null;
  if (persist && !dbId) {
    const row = db.createTaskRun({
      task_key: taskKey,
      type: type || 'task',
      label: label || 'Tác vụ',
      account_id: accountId,
      payload: payload || {},
      status: initialStatus,
      progress:
        initialStatus === 'paused_auth'
          ? '🔐 Chờ bạn xử lý xác minh / đăng nhập Facebook'
          : initialStatus === 'paused'
          ? '⏸️ Đã tạm dừng'
          : 'Đang chờ lượt chạy...',
    });
    dbId = row.id;
  }

  const task = {
    id: nextTaskId++,
    dbId,
    taskKey: taskKey || '',
    type: type || 'task',
    label: label || 'Tác vụ',
    accountId: accountId ? Number(accountId) : null,
    payload: payload || {},
    status: initialStatus,
    progress:
      initialStatus === 'paused_auth'
        ? '🔐 Chờ bạn xử lý xác minh / đăng nhập Facebook'
        : initialStatus === 'paused'
        ? '⏸️ Đã tạm dừng'
        : 'Đang chờ lượt chạy...',
    cancelRequested: false,
    pauseRequested: false,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    error: initialError || '',
    _fn: fn,
    _onCancel: onCancel,
    _resolve: resolveFn,
    _reject: rejectFn,
  };

  tasks.push(task);
  trimFinishedTasks();
  if (initialStatus === 'queued') {
    pumpTasks();
  }

  return { duplicate: false, task: formatPublicTask(task), promise };
}

function findTaskByIdOrDbId(taskId) {
  const n = Number(taskId);
  return tasks.find((t) => t.id === n || (t.dbId && t.dbId === n));
}

function pauseTask(taskId) {
  const task = findTaskByIdOrDbId(taskId);
  if (!task) return false;
  if (task.status === 'queued') {
    task.status = 'paused';
    task.pauseRequested = false;
    task.progress = '⏸️ Đã tạm dừng (bấm Tiếp tục để chạy)';
    syncTaskToDb(task);
    db.addLog('info', 'scheduler', `Đã tạm dừng tác vụ #${task.id}: ${task.label}.`);
    pumpTasks();
    return true;
  }
  if (task.status === 'running') {
    task.pauseRequested = true;
    task.progress = '⏸️ Đang hoàn tất bước an toàn để tạm dừng...';
    syncTaskToDb(task);
    db.addLog(
      'info',
      'scheduler',
      `Đã nhận yêu cầu tạm dừng thông minh cho tác vụ #${task.id}: ${task.label}...`
    );
    return true;
  }
  return false;
}

function resumeTask(taskId) {
  const task = findTaskByIdOrDbId(taskId);
  if (!task) throw new Error('Không tìm thấy tác vụ.');
  if (task.status !== 'paused' && task.status !== 'paused_auth') {
    throw new Error('Tác vụ không ở trạng thái tạm dừng.');
  }
  if (task.status === 'paused_auth' && task.accountId) {
    const acc = db.getAccountById(task.accountId);
    if (!acc || acc.status !== 'logged_in') {
      throw new Error(
        'Tài khoản vẫn chưa ở trạng thái Đã đăng nhập. Hãy mở Chrome xử lý xác minh rồi bấm "Kiểm tra phiên" trước khi tiếp tục!'
      );
    }
  }
  task.cancelRequested = false;
  task.pauseRequested = false;
  task.status = 'queued';
  task.error = '';
  task.progress = 'Đang chờ lượt tiếp tục...';
  syncTaskToDb(task);
  db.addLog('info', 'scheduler', `Đã tiếp tục tác vụ #${task.id}: ${task.label}.`);
  pumpTasks();
  return formatPublicTask(task);
}

function stopTask(taskId) {
  const task = findTaskByIdOrDbId(taskId);
  if (!task) return false;
  if (
    task.status === 'queued' ||
    task.status === 'paused' ||
    task.status === 'paused_auth'
  ) {
    task.status = 'cancelled';
    task.cancelRequested = true;
    task.pauseRequested = false;
    task.finishedAt = new Date().toISOString();
    task.progress = 'Đã hủy';
    syncTaskToDb(task);
    if (typeof task._onCancel === 'function') {
      try {
        task._onCancel();
      } catch {
        // ignore
      }
    }
    task._resolve({ cancelled: true });
    db.addLog('warn', 'scheduler', `Đã hủy tác vụ #${task.id}: ${task.label}.`);
    trimFinishedTasks();
    pumpTasks();
    return true;
  }
  if (task.status === 'running') {
    task.cancelRequested = true;
    db.addLog(
      'warn',
      'scheduler',
      `Đã nhận yêu cầu dừng tác vụ #${task.id}: ${task.label}...`
    );
    return true;
  }
  return false;
}

function stopCurrentBatch() {
  let count = 0;
  for (const t of [...tasks]) {
    if (['queued', 'running', 'paused', 'paused_auth'].includes(t.status)) {
      if (stopTask(t.id)) count++;
    }
  }
  if (count === 0) {
    db.addLog('info', 'scheduler', 'Không có tác vụ nào đang chạy.');
  }
  return count;
}

function getState() {
  const running = tasks.filter((t) => t.status === 'running').map(formatPublicTask);
  const queued = tasks.filter((t) => t.status === 'queued').map(formatPublicTask);
  const paused = tasks.filter((t) => t.status === 'paused').map(formatPublicTask);
  const pausedAuth = tasks
    .filter((t) => t.status === 'paused_auth')
    .map(formatPublicTask);
  const recent = tasks
    .filter((t) => t.status === 'done' || t.status === 'failed' || t.status === 'cancelled')
    .slice(-10)
    .reverse()
    .map(formatPublicTask);

  const busy = running.length > 0 || queued.length > 0;
  let currentTask = null;
  if (running.length === 1 && queued.length === 0) {
    currentTask = running[0].progress || running[0].label;
  } else if (running.length > 0) {
    currentTask =
      `Đang chạy ${running.length} tác vụ` +
      (queued.length > 0 ? ` (${queued.length} đang chờ)` : '') +
      `: ${running.map((r) => r.progress || r.label).join(' | ')}`;
  } else if (queued.length > 0) {
    currentTask = `Đang chờ ${queued.length} tác vụ...`;
  } else if (pausedAuth.length > 0) {
    currentTask = `🔐 ${pausedAuth.length} tác vụ đang chờ bạn xác minh Facebook`;
  } else if (paused.length > 0) {
    currentTask = `⏸️ ${paused.length} tác vụ đang tạm dừng`;
  }

  return {
    busy,
    runningCount: running.length,
    queuedCount: queued.length,
    pausedCount: paused.length,
    pausedAuthCount: pausedAuth.length,
    currentTask,
    lastTickAt,
    cancelRequested: running.some((t) => t.cancelRequested),
    tasks: { running, queued, paused, pausedAuth, recent },
  };
}

function isSourceDue(source, intervalMinutes) {
  if (!source.enabled) return false;
  if (!source.last_scanned_at) return true;
  const elapsedMs = Date.now() - new Date(source.last_scanned_at).getTime();
  return elapsedMs >= intervalMinutes * 60 * 1000;
}

function isDestinationReady(dest) {
  if (!dest || !dest.enabled) return false;
  if (!dest.last_posted_at) return true;
  const elapsedMs = Date.now() - new Date(dest.last_posted_at).getTime();
  return elapsedMs >= (dest.cooldown_minutes || 15) * 60 * 1000;
}

function resolveSourceAccountId(source) {
  if (source?.reader_account_id) return Number(source.reader_account_id);
  const all = db.listAccounts();
  const acc = all.find((a) => a.status === 'logged_in') || all[0];
  return acc ? acc.id : null;
}

async function waitBetweenPosts({
  account = null,
  durationSec = 45,
  nextLabel = 'bài tiếp theo',
  keepBrowser = false,
  idleBrowse = false,
  settings = {},
  isCancelled = () => false,
  onProgress = () => {},
}) {
  const sec = Math.max(1, Number(durationSec) || 1);
  if (keepBrowser && idleBrowse && account && sec >= 6) {
    await poster.browseFeedDuringDelay(account, sec, {
      speed: settings.mouse_speed || 'normal',
      showCursor: settings.show_mouse_cursor !== '0',
      wanderEnabled: settings.mouse_wander_enabled !== '0',
      isCancelled,
      onTick: (rem) => {
        onProgress(`Đang lướt News Feed chờ ${nextLabel}: còn ${rem}s...`);
      },
    });
    return;
  }

  for (let rem = sec; rem > 0; rem--) {
    if (isCancelled()) break;
    onProgress(`Đang nghỉ trước ${nextLabel}: còn ${rem}s...`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function executePostJobWithRetry({
  jobId,
  postId,
  posterOpts,
  ctx,
  settings,
}) {
  const maxRetries = Math.min(3, Math.max(0, Number(settings.max_retry_attempts ?? 2)));
  const retryDelaySec = Math.max(5, Number(settings.retry_delay_sec) || 20);

  let lastRes = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastRes = await poster.executePostJob(jobId, {
      ...posterOpts,
      isStopRequested: () => ctx.isStopOrPause(),
    });
    if (
      lastRes.ok ||
      lastRes.status === 'stopped_safely' ||
      isAuthFailure(lastRes)
    ) {
      if (isAuthFailure(lastRes)) {
        lastRes.status = 'paused_checkpoint';
      }
      return lastRes;
    }

    if (attempt < maxRetries && !ctx.isStopOrPause()) {
      const waitSec = retryDelaySec * (attempt + 1);
      db.addLog(
        'warn',
        'scheduler',
        `⚠️ Bài #${postId} lỗi tạm thời (${lastRes.message}). Tự thử lại lần ${attempt + 1}/${maxRetries} sau ${waitSec}s...`
      );
      for (let rem = waitSec; rem > 0; rem--) {
        if (ctx.isStopOrPause()) break;
        ctx.setProgress(
          `⚠️ Lỗi tạm thời bài #${postId}, thử lại lần ${attempt + 1}/${maxRetries} sau ${rem}s...`
        );
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  return lastRes;
}

async function runScanSourceNow(sourceId) {
  const source = db.getSourceById(sourceId);
  if (!source) throw new Error('Không tìm thấy nguồn bài.');
  const { promise } = enqueueTask({
    taskKey: `scan_source:${source.id}`,
    type: 'scan_source',
    label: `Quét nguồn "${source.name}"`,
    accountId: resolveSourceAccountId(source),
    fn: ({ setProgress, isCancelled }) =>
      scraper.scrapeSource(source, {
        isCancelled,
        onProgress: (p) => {
          setProgress(
            `Đang quét "${source.name}": ${p.scanned}/${p.maxPosts} bài (lưu mới ${p.inserted})...`
          );
        },
      }),
  });
  return await promise;
}

async function runScanAllNow() {
  const sources = db.listSources().filter((s) => s.enabled === 1);
  if (sources.length === 0) {
    return { scannedSources: 0, inserted: 0 };
  }

  const { promise } = enqueueTask({
    taskKey: 'scan_all',
    type: 'scan_all',
    label: `Quét tất cả ${sources.length} nguồn`,
    accountId: resolveSourceAccountId(sources[0]),
    fn: async ({ setProgress, isCancelled }) => {
      let totalInserted = 0;
      for (const s of sources) {
        if (isCancelled()) break;
        setProgress(`Đang quét nguồn: ${s.name}`);
        try {
          const res = await scraper.scrapeSource(s, {
            isCancelled,
            onProgress: (p) => {
              setProgress(
                `Đang quét "${s.name}": ${p.scanned}/${p.maxPosts} bài (lưu mới ${p.inserted})...`
              );
            },
          });
          totalInserted += res.inserted || 0;
        } catch (err) {
          db.addLog('error', 'scheduler', `Lỗi quét "${s.name}": ${err.message}`);
        }
      }
      return { scannedSources: sources.length, inserted: totalInserted };
    },
  });
  return await promise;
}

async function runScanTodayToVaultNow() {
  const sources = db.listSources().filter((s) => s.enabled === 1);
  if (sources.length === 0) {
    return { scannedSources: 0, inserted: 0, skipped: 0 };
  }

  const { promise } = enqueueTask({
    taskKey: 'scan_today',
    type: 'scan_today',
    label: `Cào bài hôm nay (${sources.length} nguồn)`,
    accountId: resolveSourceAccountId(sources[0]),
    fn: async ({ setProgress, isCancelled }) => {
      let totalInserted = 0;
      let totalSavedToVault = 0;
      let totalTodayOnlyDuplicate = 0;
      let totalSkipped = 0;
      for (const s of sources) {
        if (isCancelled()) break;
        setProgress(`Đang cào bài hôm nay: ${s.name}`);
        try {
          const res = await scraper.scrapeSource(s, {
            forceTodayToVault: true,
            isCancelled,
            onProgress: (p) => {
              setProgress(
                `Cào hôm nay "${s.name}": đã lưu ${p.inserted} bài (${p.savedToVault || 0} mới vào kho, ${p.todayOnlyDuplicate || 0} trùng cũ, bỏ qua ${p.skipped})...`
              );
            },
          });
          totalInserted += res.inserted || 0;
          totalSavedToVault += res.savedToVault || 0;
          totalTodayOnlyDuplicate += res.todayOnlyDuplicate || 0;
          totalSkipped += res.skipped || 0;
        } catch (err) {
          db.addLog(
            'error',
            'scheduler',
            `Lỗi cào hôm nay "${s.name}": ${err.message}`
          );
        }
      }
      notifier.notifyWindows({
        title: 'FB Repost Studio — Cào bài hôm nay xong',
        message: `Lưu ${totalInserted} bài (${totalSavedToVault} mới vào Kho, ${totalTodayOnlyDuplicate} trùng cũ).`,
        level: 'info',
      });
      return {
        scannedSources: sources.length,
        inserted: totalInserted,
        savedToVault: totalSavedToVault,
        todayOnlyDuplicate: totalTodayOnlyDuplicate,
        skipped: totalSkipped,
      };
    },
  });
  return await promise;
}

async function runSingleJobNow(jobId, { dryRun = false } = {}) {
  const job = db.getJobById(jobId);
  const dest = job ? db.getDestinationById(job.destination_id) : null;
  const { promise } = enqueueTask({
    taskKey: `single_job:${jobId}:${dryRun ? 'dry' : 'live'}`,
    type: dryRun ? 'dry_run_job' : 'single_job',
    label: `${dryRun ? 'Điền thử' : 'Đăng'} bài #${job?.post_id || jobId}`,
    accountId: dest?.account_id || null,
    fn: () => poster.executePostJob(jobId, { dryRun }),
  });
  return await promise;
}

async function runVideoItemNow(videoId, { dryRun = false } = {}) {
  const item = db.getVideoItemById(videoId);
  if (!item) throw new Error(`Không tìm thấy video #${videoId}`);
  const { promise } = enqueueTask({
    taskKey: `video_item:${videoId}:${dryRun ? 'dry' : 'live'}`,
    type: 'video_publish',
    label: `🎬 ${dryRun ? 'Điền thử' : 'Đăng'} video #${item.id} (${item.file_name || item.title})`,
    accountId: item.account_id,
    fn: (ctx) =>
      videoPoster.executeVideoItem(videoId, {
        dryRun,
        isCancelled: ctx.isCancelled,
        onProgress: ctx.setProgress,
      }),
  });
  return await promise;
}

async function runQueueNow() {
  const queued = db
    .listJobs({ status: 'queued', limit: 50 })
    .reverse()
    .filter((j) => !reservedJobIds.has(j.id));
  if (queued.length === 0) {
    return { processed: 0, success: 0 };
  }
  const res = startQueueRun({});
  return res;
}

async function tick() {
  lastTickAt = new Date().toISOString();
  const settings = db.getAllSettings();

  if (settings.video_schedule_enabled === '1') {
    const dueVideos = db.getDueVideoItems(new Date().toISOString());
    for (const vid of dueVideos) {
      const taskKey = `video_item:${vid.id}:live`;
      const alreadyActive = tasks.some(
        (t) =>
          t.taskKey === taskKey &&
          (t.status === 'queued' || t.status === 'running' || t.status === 'paused_auth')
      );
      if (alreadyActive) continue;
      enqueueTask({
        taskKey,
        type: 'video_publish',
        label: `🎬 Đăng video theo lịch #${vid.id} (${vid.file_name || vid.title})`,
        accountId: vid.account_id,
        fn: (ctx) =>
          videoPoster.executeVideoItem(vid.id, {
            dryRun: false,
            isCancelled: ctx.isCancelled,
            onProgress: ctx.setProgress,
          }),
      });
      break;
    }
  }

  if (getState().busy) return;
  if (settings.auto_mode_enabled !== '1') return;

  const intervalMin = Math.max(5, Number(settings.scan_interval_minutes) || 30);
  const sources = db.listSources().filter((s) => isSourceDue(s, intervalMin));

  if (sources.length > 0) {
    try {
      await runScanAllNow();
    } catch (err) {
      db.addLog('error', 'scheduler', `Auto scan lỗi: ${err.message}`);
    }
  }

  const queued = db.listJobs({ status: 'queued', limit: 20 }).reverse();
  const eligible = queued.find((j) =>
    isDestinationReady(db.getDestinationById(j.destination_id))
  );
  if (eligible) {
    try {
      await runSingleJobNow(eligible.id, { dryRun: false });
    } catch (err) {
      db.addLog('error', 'scheduler', `Auto post lỗi: ${err.message}`);
    }
  }
}

function startScheduler() {
  if (timer) return;
  timer = setInterval(() => {
    tick().catch((err) => {
      db.addLog('error', 'scheduler', `Tick lỗi: ${err.message}`);
    });
  }, 30000);
}

function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

async function buildFinalTextForDestination(post, destination, settings) {
  if (
    post.edited_text &&
    post.edited_text.trim() &&
    destination.rewrite_mode !== 'ai'
  ) {
    let out = post.edited_text.trim();
    out = rewriter.sanitizeForeignPhones(out, settings).text;
    const destFooter = rewriter.expandSpintax(destination.footer_text || '').trim();
    if (destFooter && !out.includes(destFooter)) {
      out = `${out}\n\n${destFooter}`;
    }
    return out;
  }
  return await rewriter.processPostText(post.original_text, {
    mode: destination.rewrite_mode || 'rule',
    settings,
    destination,
  });
}

function buildQueueRunnerFn(payload) {
  return async (ctx) => {
    const {
      jobIds = [],
      overrideDestId = null,
      actionDelaySec = null,
      delayBetweenPostsSec = null,
      shareGroups = null,
      idleBrowse = null,
      dryRun = false,
    } = payload;

    let processed = 0;
    let success = 0;
    const settings = db.getAllSettings();
    const betweenSec = Math.max(
      5,
      Number(delayBetweenPostsSec ?? settings.delay_between_posts_sec) || 45
    );
    const keepBrowser = settings.keep_browser_during_batch !== '0';
    const useIdleBrowse =
      idleBrowse !== null && idleBrowse !== undefined
        ? Boolean(idleBrowse)
        : settings.idle_browse_enabled !== '0';
    const overrideDest = overrideDestId
      ? db.getDestinationById(Number(overrideDestId))
      : null;
    const openedAccountIds = new Set();
    const checkpointAccountIds = new Set();
    let remainingIds = [...jobIds];

    try {
      for (let i = 0; i < jobIds.length; i++) {
        if (ctx.isStopOrPause()) {
          return { paused: ctx.isPauseRequested(), processed, success };
        }
        const jobId = jobIds[i];
        const rawJob = db.getJobById(jobId);
        if (!rawJob || rawJob.status !== 'queued') {
          remainingIds = remainingIds.filter((id) => id !== jobId);
          ctx.updatePayload({ ...payload, jobIds: remainingIds });
          continue;
        }

        let effectiveJob = rawJob;
        const dest = overrideDest || db.getDestinationById(rawJob.destination_id);
        if (!dest || !dest.enabled) continue;

        const nextRaw = i < jobIds.length - 1 ? db.getJobById(jobIds[i + 1]) : null;
        const nextDest =
          overrideDest ||
          (nextRaw ? db.getDestinationById(nextRaw.destination_id) : null);
        const hasNextSameAccount = Boolean(
          !dryRun &&
            keepBrowser &&
            nextDest &&
            nextDest.enabled &&
            nextDest.account_id === dest.account_id
        );

        if (overrideDest) {
          const post = db.getPostById(rawJob.post_id);
          const finalText = post
            ? await buildFinalTextForDestination(post, overrideDest, settings)
            : rawJob.final_text;
          effectiveJob = db.reassignJobToDestination(
            rawJob.id,
            overrideDest.id,
            finalText
          );
        }

        ctx.setProgress(
          `${dryRun ? '[Điền thử] ' : ''}Đang đăng bài #${effectiveJob.post_id} (${i + 1}/${jobIds.length}) lên "${dest.name}"...`
        );
        const res = await executePostJobWithRetry({
          jobId: effectiveJob.id,
          postId: effectiveJob.post_id,
          posterOpts: {
            dryRun: Boolean(dryRun),
            overrideShareGroups: Array.isArray(shareGroups) ? shareGroups : null,
            overrideActionDelaySec:
              actionDelaySec !== null && actionDelaySec !== undefined
                ? Number(actionDelaySec)
                : null,
            keepBrowserOpen: hasNextSameAccount,
          },
          ctx,
          settings,
        });

        openedAccountIds.add(dest.account_id);
        if (res.status === 'stopped_safely') {
          return { paused: ctx.isPauseRequested(), processed, success };
        }
        if (res.status === 'paused_checkpoint') {
          checkpointAccountIds.add(dest.account_id);
          pauseAccountTasksForAuth(dest.account_id, res.message);
          return { pausedAuth: true, message: res.message, processed, success };
        }

        processed++;
        if (res.ok) success++;
        remainingIds = remainingIds.filter((id) => id !== jobId);
        reservedJobIds.delete(jobId);
        ctx.updatePayload({ ...payload, jobIds: remainingIds });

        if (!dryRun && i < jobIds.length - 1 && !ctx.isStopOrPause()) {
          if (hasNextSameAccount) {
            await waitBetweenPosts({
              account: db.getAccountById(dest.account_id),
              durationSec: betweenSec,
              nextLabel: 'bài tiếp theo',
              keepBrowser: true,
              idleBrowse: useIdleBrowse,
              settings,
              isCancelled: () => ctx.isStopOrPause(),
              onProgress: ctx.setProgress,
            });
          } else {
            await browserManager.closeAccountBrowser(dest.account_id);
            await waitBetweenPosts({
              durationSec: betweenSec,
              nextLabel: 'bài tiếp theo',
              isCancelled: () => ctx.isStopOrPause(),
              onProgress: ctx.setProgress,
            });
          }
        }
      }

      const summary = `${dryRun ? '[Điền thử] ' : ''}Đã chạy xong hàng đợi: thành công ${success}/${processed} bài.`;
      db.addLog('info', 'scheduler', summary);
      notifier.notifyWindows({
        title: 'FB Repost Studio — Hoàn thành hàng đợi',
        message: summary,
        level: 'info',
      });
      return { processed, success };
    } finally {
      if (!ctx.isPauseRequested()) {
        jobIds.forEach((id) => reservedJobIds.delete(id));
      }
      if (!dryRun) {
        for (const accId of openedAccountIds) {
          if (!checkpointAccountIds.has(accId)) {
            await browserManager.closeAccountBrowser(accId);
          }
        }
      }
    }
  };
}

function startBatchPublish({
  destinationId,
  maxPosts = 3,
  actionDelaySec = 2,
  delayBetweenPostsSec = 60,
  shareGroups = null,
  order = 'newest',
  postSourceMode = 'unposted',
  dryRun = false,
}) {
  const dest = db.getDestinationById(Number(destinationId));
  if (!dest) {
    throw new Error('Không tìm thấy đích đăng đã chọn.');
  }

  db.setSettings({
    post_action_delay_sec: String(actionDelaySec),
    post_batch_limit: String(maxPosts),
    delay_between_posts_sec: String(delayBetweenPostsSec),
    post_order: String(order || 'newest'),
    post_destination_id: String(dest.id),
  });

  if (Array.isArray(shareGroups)) {
    db.updateDestination(dest.id, { share_groups: shareGroups });
  }

  const allPosts =
    postSourceMode === 'scraped_today'
      ? db.listPosts({ status: 'all', todayOnly: true, limit: 500 })
      : db.listPosts({ status: 'all', limit: 2000 });
  const todayStr = new Date().toISOString().slice(0, 10);
  const eligible = allPosts.filter((p) => {
    if (p.status === 'ignored') return false;
    if (postSourceMode === 'saved_unposted') {
      if (p.is_saved !== 1) return false;
      return !(p.jobs || []).some(
        (j) => j.destination_id === dest.id && j.status === 'success'
      );
    }
    if (postSourceMode === 'saved_repost') {
      if (p.is_saved !== 1) return false;
      return !(p.last_reposted_at || '').startsWith(todayStr);
    }
    const hasSuccess = (p.jobs || []).some(
      (j) => j.destination_id === dest.id && j.status === 'success'
    );
    return !hasSuccess;
  });

  if (eligible.length === 0) {
    throw new Error('Không còn bài nào chưa đăng cho đích này.');
  }

  const ordered =
    order === 'oldest' ? [...eligible].reverse() : [...eligible];
  const limit = dryRun ? 1 : Math.max(1, Number(maxPosts) || 1);
  const selected = ordered.slice(0, limit);

  const settings = db.getAllSettings();
  const jobIds = [];
  for (const post of selected) {
    const job = db.createOrGetJob({
      post_id: post.id,
      destination_id: dest.id,
      final_text: post.edited_text || post.original_text,
      forceReset: postSourceMode === 'saved_repost',
    });
    jobIds.push(job.id);
    reservedJobIds.add(job.id);
  }

  const payload = {
    jobIds,
    overrideDestId: dest.id,
    actionDelaySec,
    delayBetweenPostsSec,
    shareGroups,
    dryRun,
  };

  const { duplicate, task, promise } = enqueueTask({
    taskKey: `batch:${dest.id}:${jobIds.join(',')}`,
    type: dryRun ? 'batch_dryrun' : 'queue_run',
    label: `${dryRun ? '[Điền thử] ' : ''}Đăng ${selected.length} bài → "${dest.name}"`,
    accountId: dest.account_id,
    payload,
    persist: !dryRun,
    onCancel: () => jobIds.forEach((id) => reservedJobIds.delete(id)),
    fn: buildQueueRunnerFn(payload),
  });

  promise.catch(() => {});
  return {
    started: true,
    duplicate,
    taskId: task.id,
    status: task.status,
    totalSelected: selected.length,
  };
}

function resolveTargetDestination({
  destinationId = null,
  accountId = null,
  shareGroups = null,
} = {}) {
  if (destinationId) {
    const dest = db.getDestinationById(Number(destinationId));
    if (!dest) throw new Error('Không tìm thấy đích đăng đã chọn.');
    return dest;
  }
  if (accountId) {
    const accId = Number(accountId);
    const acc = db.getAccountById(accId);
    if (!acc) throw new Error('Không tìm thấy tài khoản Chrome đã chọn.');
    const existing =
      db
        .listDestinations()
        .find((d) => d.account_id === accId && d.type === 'profile') ||
      db.listDestinations().find((d) => d.account_id === accId);
    if (existing) return existing;
    return db.createDestination({
      name: acc.name,
      type: 'profile',
      url: '',
      account_id: acc.id,
      share_groups: Array.isArray(shareGroups) ? shareGroups : [],
    });
  }
  return null;
}

function startQueueRun({
  destinationId = null,
  accountId = null,
  explicitJobIds = null,
  maxPosts = 0,
  actionDelaySec = null,
  delayBetweenPostsSec = null,
  shareGroups = null,
  idleBrowse = null,
  dryRun = false,
} = {}) {
  const queued = Array.isArray(explicitJobIds)
    ? explicitJobIds
        .map((id) => db.getJobById(id))
        .filter((j) => j && j.status === 'queued' && !reservedJobIds.has(j.id))
    : db
        .listJobs({ status: 'queued', limit: 200 })
        .reverse()
        .filter((j) => !reservedJobIds.has(j.id));

  if (queued.length === 0) {
    throw new Error('Không còn bài nào đang chờ (chưa được xếp lịch) trong hàng đợi.');
  }

  const overrideDest = resolveTargetDestination({
    destinationId,
    accountId,
    shareGroups,
  });

  const settingUpdates = { task_concurrency_mode: 'round_robin' };
  if (actionDelaySec !== null && actionDelaySec !== undefined) {
    settingUpdates.post_action_delay_sec = String(actionDelaySec);
  }
  if (delayBetweenPostsSec !== null && delayBetweenPostsSec !== undefined) {
    settingUpdates.delay_between_posts_sec = String(delayBetweenPostsSec);
  }
  if (overrideDest) {
    settingUpdates.post_destination_id = String(overrideDest.id);
  }
  if (Object.keys(settingUpdates).length > 0) {
    db.setSettings(settingUpdates);
  }
  if (overrideDest && Array.isArray(shareGroups)) {
    db.updateDestination(overrideDest.id, { share_groups: shareGroups });
  }

  const limit = dryRun
    ? 1
    : Number(maxPosts) > 0
    ? Math.min(queued.length, Number(maxPosts))
    : queued.length;
  const selected = queued.slice(0, limit);
  const selectedIds = selected.map((j) => j.id);
  selectedIds.forEach((id) => reservedJobIds.add(id));

  const firstDest = overrideDest || db.getDestinationById(selected[0].destination_id);
  const payload = {
    jobIds: selectedIds,
    overrideDestId: overrideDest ? overrideDest.id : null,
    actionDelaySec,
    delayBetweenPostsSec,
    shareGroups,
    idleBrowse,
    dryRun,
  };

  const { duplicate, task, promise } = enqueueTask({
    taskKey: `queue:${overrideDest?.id || 'mixed'}:${selectedIds.join(',')}`,
    type: dryRun ? 'queue_dryrun' : 'queue_run',
    label: `${dryRun ? '[Điền thử] ' : ''}Hàng đợi ${selected.length} bài${overrideDest ? ` → "${overrideDest.name}"` : ''}`,
    accountId: firstDest?.account_id || null,
    payload,
    persist: !dryRun,
    onCancel: () => selectedIds.forEach((id) => reservedJobIds.delete(id)),
    fn: buildQueueRunnerFn(payload),
  });

  promise.catch(() => {});
  return {
    started: true,
    duplicate,
    taskId: task.id,
    status: task.status,
    totalSelected: selected.length,
    destination: overrideDest,
  };
}

function startMultiAccountQueueRun({
  targets = [],
  concurrencyMode = null,
  maxParallel = null,
  maxPostsPerAccount = 0,
  actionDelaySec = null,
  delayBetweenPostsSec = null,
  shareGroups = null,
  idleBrowse = null,
  dryRun = false,
} = {}) {
  const settingUpdates = {};
  if (concurrencyMode) settingUpdates.task_concurrency_mode = concurrencyMode;
  if (maxParallel) settingUpdates.max_parallel_accounts = String(maxParallel);
  if (Object.keys(settingUpdates).length > 0) {
    db.setSettings(settingUpdates);
  }

  const available = db
    .listJobs({ status: 'queued', limit: 200 })
    .reverse()
    .filter((j) => !reservedJobIds.has(j.id));
  if (available.length === 0) {
    throw new Error('Không còn bài nào đang chờ (chưa được xếp lịch) trong hàng đợi.');
  }

  const cleanTargets = Array.isArray(targets) ? targets : [];
  if (cleanTargets.length === 0) {
    return startQueueRun({
      maxPosts: maxPostsPerAccount,
      actionDelaySec,
      delayBetweenPostsSec,
      shareGroups,
      idleBrowse,
      dryRun,
    });
  }

  const perAccLimit =
    dryRun
      ? 1
      : Number(maxPostsPerAccount) > 0
      ? Number(maxPostsPerAccount)
      : Math.max(1, Math.ceil(available.length / cleanTargets.length));

  const results = [];
  let cursor = 0;
  for (const target of cleanTargets) {
    const slice = available.slice(cursor, cursor + perAccLimit);
    cursor += slice.length;
    if (slice.length === 0) break;
    const r = startQueueRun({
      destinationId: target.destination_id ? Number(target.destination_id) : null,
      accountId: target.account_id ? Number(target.account_id) : null,
      explicitJobIds: slice.map((j) => j.id),
      maxPosts: slice.length,
      actionDelaySec,
      delayBetweenPostsSec,
      shareGroups,
      idleBrowse,
      dryRun,
    });
    results.push(r);
  }

  return {
    started: true,
    tasks: results,
    taskId: results[0]?.taskId,
    status: results[0]?.status,
    totalSelected: results.reduce((s, r) => s + (r.totalSelected || 0), 0),
  };
}

function buildRoundRobinRunnerFn(payload) {
  return async (ctx) => {
    const {
      destIds = [],
      jobIds = [],
      nextIdx = 0,
      actionDelaySec = null,
      delayBetweenPostsSec = null,
      shareGroups = null,
      idleBrowse = null,
      dryRun = false,
    } = payload;

    const settings = db.getAllSettings();
    const betweenSec = Math.max(
      5,
      Number(delayBetweenPostsSec ?? settings.delay_between_posts_sec) || 45
    );
    const useIdleBrowse =
      idleBrowse !== null && idleBrowse !== undefined
        ? Boolean(idleBrowse)
        : settings.idle_browse_enabled !== '0';
    const browseOpts = {
      speed: settings.mouse_speed || 'normal',
      showCursor: settings.show_mouse_cursor !== '0',
      wanderEnabled: settings.mouse_wander_enabled !== '0',
    };

    let dests = destIds
      .map((id) => db.getDestinationById(Number(id)))
      .filter((d) => d && d.enabled);
    if (dests.length === 0) throw new Error('Không có tài khoản đích hợp lệ.');

    const blockedAccIds = new Set();
    const openedAccIds = new Set();
    const postingAccIds = new Set();
    let loopStopped = false;
    let remainingIds = [...jobIds];
    let rotation = Number(nextIdx) || 0;
    let processed = 0;
    let success = 0;

    const activeDests = () => dests.filter((d) => !blockedAccIds.has(d.account_id));

    const startWorker = async (d) => {
      const acc = db.getAccountById(d.account_id);
      if (!acc) return;
      openedAccIds.add(acc.id);
      while (
        !loopStopped &&
        !ctx.isStopOrPause() &&
        !blockedAccIds.has(acc.id)
      ) {
        if (postingAccIds.has(acc.id)) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        await poster
          .browseFeedStep(acc, {
            ...browseOpts,
            isCancelled: () =>
              loopStopped ||
              ctx.isStopOrPause() ||
              postingAccIds.has(acc.id) ||
              blockedAccIds.has(acc.id),
          })
          .catch(() => {});
      }
    };

    const workerPromises =
      !dryRun && useIdleBrowse ? dests.map((d) => startWorker(d)) : [];

    try {
      if (!dryRun && useIdleBrowse) {
        db.addLog(
          'info',
          'scheduler',
          `Đang mở ${dests.length} profile Chrome (lướt FB liên tục, không tải lại trang)...`
        );
        for (let w = 0; w < 5; w++) {
          if (ctx.isStopOrPause()) break;
          ctx.setProgress(`Đang mở ${dests.length} profile Chrome lướt FB...`);
          await new Promise((r) => setTimeout(r, 1000));
        }
      }

      while (remainingIds.length > 0) {
        if (ctx.isStopOrPause()) {
          return { paused: ctx.isPauseRequested(), processed, success };
        }
        const list = activeDests();
        if (list.length === 0) {
          return {
            pausedAuth: true,
            message: 'Tất cả tài khoản đều cần xác minh / đăng nhập lại Facebook.',
            processed,
            success,
          };
        }

        const dest = list[rotation % list.length];
        const jobId = remainingIds[0];
        const rawJob = db.getJobById(jobId);
        remainingIds = remainingIds.slice(1);
        if (!rawJob || rawJob.status !== 'queued') {
          reservedJobIds.delete(jobId);
          ctx.updatePayload({ ...payload, jobIds: remainingIds, nextIdx: rotation });
          continue;
        }

        const post = db.getPostById(rawJob.post_id);
        const finalText = post
          ? await buildFinalTextForDestination(post, dest, settings)
          : rawJob.final_text;
        const job = db.reassignJobToDestination(rawJob.id, dest.id, finalText);

        ctx.setProgress(
          `${dryRun ? '[Điền thử] ' : ''}Luân phiên: đăng bài #${job.post_id} bằng "${dest.name}" (còn ${remainingIds.length} bài)...`
        );
        openedAccIds.add(dest.account_id);
        postingAccIds.add(dest.account_id);
        let res;
        try {
          res = await executePostJobWithRetry({
            jobId: job.id,
            postId: job.post_id,
            posterOpts: {
              dryRun: Boolean(dryRun),
              overrideShareGroups: Array.isArray(shareGroups) ? shareGroups : null,
              overrideActionDelaySec:
                actionDelaySec !== null && actionDelaySec !== undefined
                  ? Number(actionDelaySec)
                  : null,
              keepBrowserOpen: true,
            },
            ctx,
            settings,
          });
        } finally {
          postingAccIds.delete(dest.account_id);
        }

        if (res.status === 'stopped_safely') {
          remainingIds = [jobId, ...remainingIds];
          ctx.updatePayload({ ...payload, jobIds: remainingIds, nextIdx: rotation });
          return { paused: ctx.isPauseRequested(), processed, success };
        }

        reservedJobIds.delete(jobId);
        if (res.status === 'paused_checkpoint') {
          blockedAccIds.add(dest.account_id);
          db.addLog(
            'warn',
            'scheduler',
            `🔐 "${dest.name}" cần xác minh/đăng nhập. Tạm bỏ nick này khỏi vòng luân phiên, các nick khác vẫn tiếp tục.`
          );
          notifier.notifyWindows({
            title: 'FB Repost Studio — Cần xử lý Facebook',
            message: `"${dest.name}": ${res.message || 'cần xác minh / đăng nhập lại'}`,
            level: 'warn',
          });
        } else {
          processed++;
          if (res.ok) success++;
        }

        rotation++;
        ctx.updatePayload({ ...payload, jobIds: remainingIds, nextIdx: rotation });

        if (remainingIds.length > 0 && !ctx.isStopOrPause()) {
          const nextList = activeDests();
          const nextDest = nextList.length ? nextList[rotation % nextList.length] : null;
          const nextLabel = nextDest ? `lượt "${nextDest.name}"` : 'bài tiếp theo';
          for (let rem = betweenSec; rem > 0; rem--) {
            if (ctx.isStopOrPause()) break;
            ctx.setProgress(
              useIdleBrowse && !dryRun
                ? `${nextList.length} Chrome đang lướt FB, chờ ${nextLabel}: còn ${rem}s...`
                : `Đang nghỉ trước ${nextLabel}: còn ${rem}s...`
            );
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }

      const summary = `${dryRun ? '[Điền thử] ' : ''}Đã chạy xong luân phiên ${dests.length} tài khoản: thành công ${success}/${processed} bài.`;
      db.addLog('info', 'scheduler', summary);
      notifier.notifyWindows({
        title: 'FB Repost Studio — Hoàn thành luân phiên',
        message: summary,
        level: 'info',
      });
      return { processed, success };
    } finally {
      loopStopped = true;
      await Promise.allSettled(workerPromises);
      if (!ctx.isPauseRequested()) {
        jobIds.forEach((id) => reservedJobIds.delete(id));
      }
      if (!dryRun) {
        for (const accId of openedAccIds) {
          if (!blockedAccIds.has(accId)) {
            await browserManager.closeAccountBrowser(accId);
          }
        }
      }
    }
  };
}

function startRoundRobinQueueRun({
  targets = [],
  maxPostsPerAccount = 0,
  actionDelaySec = null,
  delayBetweenPostsSec = null,
  shareGroups = null,
  idleBrowse = null,
  dryRun = false,
} = {}) {
  const dests = [];
  for (const t of Array.isArray(targets) ? targets : []) {
    const d = resolveTargetDestination({
      destinationId: t.destination_id ? Number(t.destination_id) : null,
      accountId: t.account_id ? Number(t.account_id) : null,
      shareGroups,
    });
    if (d && !dests.some((x) => x.account_id === d.account_id)) dests.push(d);
  }
  if (dests.length === 0) throw new Error('Hãy chọn ít nhất 1 tài khoản.');

  const available = db
    .listJobs({ status: 'queued', limit: 300 })
    .reverse()
    .filter((j) => !reservedJobIds.has(j.id));
  if (available.length === 0) {
    throw new Error('Không còn bài nào đang chờ (chưa được xếp lịch) trong hàng đợi.');
  }

  const totalLimit = dryRun
    ? 1
    : Number(maxPostsPerAccount) > 0
    ? Number(maxPostsPerAccount) * dests.length
    : available.length;
  const selected = available.slice(0, totalLimit);
  const jobIds = selected.map((j) => j.id);
  jobIds.forEach((id) => reservedJobIds.add(id));

  const settingUpdates = { task_concurrency_mode: 'round_robin' };
  if (actionDelaySec !== null && actionDelaySec !== undefined) {
    settingUpdates.post_action_delay_sec = String(actionDelaySec);
  }
  if (delayBetweenPostsSec !== null && delayBetweenPostsSec !== undefined) {
    settingUpdates.delay_between_posts_sec = String(delayBetweenPostsSec);
  }
  if (Object.keys(settingUpdates).length) db.setSettings(settingUpdates);
  if (Array.isArray(shareGroups)) {
    dests.forEach((d) => db.updateDestination(d.id, { share_groups: shareGroups }));
  }

  const payload = {
    destIds: dests.map((d) => d.id),
    jobIds,
    nextIdx: 0,
    actionDelaySec,
    delayBetweenPostsSec,
    shareGroups,
    idleBrowse,
    dryRun,
  };

  const { duplicate, task, promise } = enqueueTask({
    taskKey: `round_robin:${payload.destIds.join(',')}:${jobIds.join(',')}`,
    type: 'round_robin',
    label: `${dryRun ? '[Điền thử] ' : ''}Luân phiên ${dests.length} nick (${jobIds.length} bài): ${dests.map((d) => d.name).join(' → ')}`,
    accountId: null,
    payload,
    persist: !dryRun,
    onCancel: () => jobIds.forEach((id) => reservedJobIds.delete(id)),
    fn: buildRoundRobinRunnerFn(payload),
  });
  promise.catch(() => {});

  return {
    started: true,
    duplicate,
    taskId: task.id,
    status: task.status,
    totalSelected: jobIds.length,
  };
}

function recoverInterruptedTasks({ autoPump = true } = {}) {
  db.resetRunningJobsToQueued();
  const rows = db.listActiveTaskRuns();
  let recoveredCount = 0;
  let pausedCount = 0;

  for (const row of rows) {
    if (tasks.some((t) => t.dbId === row.id)) continue;
    const payload = db.safeJsonParse(row.payload_json || '{}', {});
    const jobIds = Array.isArray(payload.jobIds) ? payload.jobIds : [];
    const isPaused = row.status === 'paused' || row.status === 'paused_auth';

    if (row.type === 'round_robin') {
      if (jobIds.length === 0) {
        db.updateTaskRun(row.id, { status: 'done', finished_at: new Date().toISOString() });
        continue;
      }
      jobIds.forEach((id) => reservedJobIds.add(id));
      const { promise } = enqueueTask({
        taskKey: row.task_key,
        type: row.type,
        label: row.label,
        accountId: null,
        payload,
        persist: true,
        existingDbId: row.id,
        initialStatus: isPaused ? row.status : 'queued',
        initialError: row.error_message || '',
        onCancel: () => jobIds.forEach((id) => reservedJobIds.delete(id)),
        fn: buildRoundRobinRunnerFn(payload),
      });
      promise.catch(() => {});
      if (isPaused) pausedCount++;
      else {
        recoveredCount++;
        db.updateTaskRun(row.id, { status: 'queued' });
        db.addLog('info', 'scheduler', `🔄 Khôi phục tác vụ luân phiên #${row.id}: ${row.label}.`);
      }
      continue;
    }

    if (row.type === 'queue_run' || row.type === 'batch_publish') {
      if (jobIds.length === 0) {
        db.updateTaskRun(row.id, {
          status: 'done',
          finished_at: new Date().toISOString(),
        });
        continue;
      }
      jobIds.forEach((id) => reservedJobIds.add(id));
      const { promise } = enqueueTask({
        taskKey: row.task_key,
        type: row.type,
        label: row.label,
        accountId: row.account_id,
        payload,
        persist: true,
        existingDbId: row.id,
        initialStatus: isPaused ? row.status : 'queued',
        initialError: row.error_message || '',
        onCancel: () => jobIds.forEach((id) => reservedJobIds.delete(id)),
        fn: buildQueueRunnerFn(payload),
      });
      promise.catch(() => {});
      if (isPaused) pausedCount++;
      else {
        recoveredCount++;
        db.updateTaskRun(row.id, { status: 'queued' });
        db.addLog(
          'info',
          'scheduler',
          `🔄 Khôi phục tác vụ dang dở #${row.id}: ${row.label} từ SQLite.`
        );
      }
    }
  }

  if (autoPump && recoveredCount > 0) {
    setTimeout(pumpTasks, 2000);
  }
  return { recoveredCount, pausedCount };
}

module.exports = {
  getState,
  startScheduler,
  stopScheduler,
  pauseTask,
  resumeTask,
  stopTask,
  stopCurrentBatch,
  enqueueTask,
  recoverInterruptedTasks,
  executePostJobWithRetry,
  isAuthFailure,
  buildFinalTextForDestination,
  startBatchPublish,
  runScanSourceNow,
  runScanAllNow,
  runScanTodayToVaultNow,
  runSingleJobNow,
  runVideoItemNow,
  runQueueNow,
  startQueueRun,
  startMultiAccountQueueRun,
  startRoundRobinQueueRun,
};
