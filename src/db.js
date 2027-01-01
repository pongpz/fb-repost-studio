const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PROFILES_DIR = path.join(DATA_DIR, 'profiles');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const DB_PATH = path.join(DATA_DIR, 'app.db');

let db = null;

const DEFAULT_SETTINGS = {
  ai_provider: 'gemini',
  ai_api_key: '',
  ai_model: 'gemini-3.5-flash-lite',
  ai_base_url: 'https://api.openai.com/v1',
  ai_prompt:
    'Hãy viết lại nhẹ nhàng bài viết Facebook sau bằng tiếng Việt tự nhiên, giữ nguyên ý chính, thông tin quan trọng, số điện thoại/liên hệ (nếu có) và cảm xúc, chỉ thay đổi cách diễn đạt để tránh trùng lặp. Không thêm lời giải thích, chỉ trả về nội dung bài viết.',
  rule_replacements_json: '[]',
  default_prefix: '',
  default_footer: '',
  default_hashtags: '',
  contact_replacement: '',
  strip_phone_and_names: '',
  hashtag_blank_lines: '3',
  hashtags_phuoc_hai:
    '#phuochai #bdsphuochai #datnenphuochai #datbienphuochai #datphuochai #batdongsanphuochai #datnenbariavungtau #bdsvungtau #batdongsan #muabandat #datnengiare #datngop #chinhchu',
  hashtags_dat_do:
    '#datdo #bdsdatdo #datnendatdo #batdongsandatdo #datdatdo #bandatdatdo #muadatdatdo #datnenlongdiendatdo #bdsbariavungtau #datnenbariavungtau #datnengiare #datngop #chinhchu',
  hashtags_other:
    '#bdsbariavungtau #datnenbariavungtau #bdsvungtau #batdongsan #muabandat #datnengiare #datngop #chinhchu',
  default_rewrite_mode: 'rule',
  auto_mode_enabled: '0',
  auto_approve_scraped: '0',
  scan_interval_minutes: '30',
  delay_between_posts_sec: '45',
  post_action_delay_sec: '2',
  post_batch_limit: '3',
  post_order: 'newest',
  post_destination_id: '',
  favorite_groups_json: '[]',
  mouse_speed: 'normal',
  show_mouse_cursor: '1',
  mouse_wander_enabled: '1',
  keep_browser_during_batch: '1',
  idle_browse_enabled: '1',
  task_concurrency_mode: 'parallel_by_account',
  max_parallel_accounts: '2',
  max_retry_attempts: '2',
  retry_delay_sec: '20',
  windows_notify_enabled: '1',
  filter_image_watermark: '1',
  watermark_action: 'skip_post',
  image_watermark_keywords:
    'batdongsan, nhadat, realty, hotline, zalo, tiktok, .com, .vn',
  scrape_headless: '0',
  headless: '0',
  video_schedule_enabled: '0',
  video_schedule_account_id: '',
  video_schedule_slots: '11:30,20:00',
  video_schedule_jitter_min: '0',
  video_schedule_post_tiktok: '1',
  video_schedule_post_fb_profile: '1',
  video_schedule_post_youtube: '1',
  video_schedule_post_fb_pages_json: '[]',
  video_schedule_folder: '',
  video_schedule_default_hashtags: '#phuochai #bdsphuochai #datnenbariavungtau #batdongsan',
  video_spread_account_ids_json: '[]',
  video_spread_page_urls_json: '[]',
  video_spread_gap_days: '3',
  video_spread_use_ffmpeg: '1',
  video_spread_caption_mode: 'auto',
  update_repo: 'pongpz/fb-repost-studio',
  update_branch: 'main',
  update_github_token: '',
};

function ensureDirs() {
  for (const dir of [DATA_DIR, PROFILES_DIR, MEDIA_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function nowIso() {
  return new Date().toISOString();
}

function getLocalDayBoundsIso(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const start = new Date(y, date.getMonth(), date.getDate(), 0, 0, 0, 0);
  const end = new Date(y, date.getMonth(), date.getDate(), 23, 59, 59, 999);
  return {
    todayYmd: `${y}-${m}-${d}`,
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}

function initDb(customDbPath = null) {
  ensureDirs();
  const targetPath = customDbPath || DB_PATH;
  db = new DatabaseSync(targetPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'both',
      profile_dir TEXT NOT NULL,
      profile_url TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'not_logged_in',
      last_checked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      reader_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      max_posts_per_scan INTEGER NOT NULL DEFAULT 5,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_scanned_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS destinations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'profile',
      url TEXT DEFAULT '',
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      page_switch_name TEXT DEFAULT '',
      footer_text TEXT DEFAULT '',
      rewrite_mode TEXT NOT NULL DEFAULT 'rule',
      enabled INTEGER NOT NULL DEFAULT 1,
      cooldown_minutes INTEGER NOT NULL DEFAULT 15,
      share_groups_json TEXT NOT NULL DEFAULT '[]',
      last_posted_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
      external_key TEXT NOT NULL UNIQUE,
      source_url TEXT DEFAULT '',
      original_text TEXT NOT NULL DEFAULT '',
      edited_text TEXT NOT NULL DEFAULT '',
      images_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      scraped_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      destination_id INTEGER NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
      final_text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      sort_order INTEGER NOT NULL DEFAULT 0,
      error_message TEXT DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      finished_at TEXT,
      UNIQUE(post_id, destination_id)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL DEFAULT 'info',
      category TEXT NOT NULL DEFAULT 'system',
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_key TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL,
      label TEXT NOT NULL,
      account_id INTEGER,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued',
      progress TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS video_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL,
      file_name TEXT NOT NULL DEFAULT '',
      file_size INTEGER NOT NULL DEFAULT 0,
      thumbnail_path TEXT NOT NULL DEFAULT '',
      source_video_id INTEGER DEFAULT NULL,
      target_page_url TEXT NOT NULL DEFAULT '',
      is_variant INTEGER NOT NULL DEFAULT 0,
      needs_variant INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      post_tiktok INTEGER NOT NULL DEFAULT 1,
      post_fb_profile INTEGER NOT NULL DEFAULT 1,
      post_youtube INTEGER NOT NULL DEFAULT 1,
      fb_page_urls_json TEXT NOT NULL DEFAULT '[]',
      scheduled_at TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      tiktok_status TEXT NOT NULL DEFAULT 'pending',
      fb_profile_status TEXT NOT NULL DEFAULT 'pending',
      youtube_status TEXT NOT NULL DEFAULT 'pending',
      fb_pages_status_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT NOT NULL DEFAULT '',
      posted_at TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(k, String(v));
  }
  try {
    db.exec(
      "UPDATE settings SET value = 'gemini-3.5-flash-lite' WHERE key = 'ai_model' AND value IN ('gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash')"
    );
  } catch {
    // ignore
  }

  try {
    db.exec(
      "ALTER TABLE destinations ADD COLUMN share_groups_json TEXT NOT NULL DEFAULT '[]'"
    );
  } catch {
    // column already exists
  }

  const alterStmts = [
    "ALTER TABLE posts ADD COLUMN is_saved INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE posts ADD COLUMN post_date TEXT DEFAULT ''",
    "ALTER TABLE posts ADD COLUMN repost_count INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE posts ADD COLUMN last_reposted_at TEXT DEFAULT ''",
    "ALTER TABLE sources ADD COLUMN scan_mode TEXT NOT NULL DEFAULT 'latest'",
    "ALTER TABLE sources ADD COLUMN scan_date_from TEXT DEFAULT ''",
    "ALTER TABLE sources ADD COLUMN scan_date_to TEXT DEFAULT ''",
    "ALTER TABLE posts ADD COLUMN content_hash TEXT DEFAULT ''",
    "ALTER TABLE posts ADD COLUMN search_text TEXT DEFAULT ''",
    "ALTER TABLE accounts ADD COLUMN groups_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE accounts ADD COLUMN groups_scanned_at TEXT DEFAULT ''",
    "ALTER TABLE video_items ADD COLUMN post_youtube INTEGER NOT NULL DEFAULT 1",
    "ALTER TABLE video_items ADD COLUMN youtube_status TEXT NOT NULL DEFAULT 'pending'",
    "ALTER TABLE video_items ADD COLUMN thumbnail_path TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE video_items ADD COLUMN source_video_id INTEGER DEFAULT NULL",
    "ALTER TABLE video_items ADD COLUMN target_page_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE video_items ADD COLUMN is_variant INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE video_items ADD COLUMN needs_variant INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE post_jobs ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
  ];
  for (const sql of alterStmts) {
    try {
      db.exec(sql);
    } catch {
      // column already exists
    }
  }
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_posts_content_hash ON posts(content_hash)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_video_items_sched ON video_items(status, scheduled_at)');
  } catch {
    // ignore
  }

  // Deduplicate existing spread rows and enforce unique index on (source_video_id, account_id, target_page_url)
  try {
    const spreadRows = db
      .prepare('SELECT id, source_video_id, account_id, target_page_url, fb_page_urls_json FROM video_items WHERE source_video_id IS NOT NULL ORDER BY id ASC')
      .all();
    const seenSpread = new Set();
    const delDup = db.prepare('DELETE FROM video_items WHERE id = ?');
    const updNorm = db.prepare('UPDATE video_items SET target_page_url = ?, fb_page_urls_json = ? WHERE id = ?');
    for (const r of spreadRows) {
      const normUrl = normalizeFbPageUrl(r.target_page_url);
      if (normUrl !== r.target_page_url) {
        const nextArr = normUrl ? [normUrl] : safeJsonParse(r.fb_page_urls_json || '[]', []);
        updNorm.run(normUrl, JSON.stringify(nextArr), r.id);
      }
      const key = `${r.source_video_id}|${r.account_id}|${normUrl}`;
      if (seenSpread.has(key)) {
        delDup.run(r.id);
      } else {
        seenSpread.add(key);
      }
    }
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_video_items_spread_uniq ON video_items(source_video_id, account_id, target_page_url) WHERE source_video_id IS NOT NULL'
    );
  } catch {
    // ignore
  }

  // Backfill content_hash and search_text for existing rows
  const needBackfill = db
    .prepare(
      "SELECT id, original_text, edited_text FROM posts WHERE content_hash = '' OR search_text = ''"
    )
    .all();
  if (needBackfill.length > 0) {
    const upd = db.prepare(
      'UPDATE posts SET content_hash = ?, search_text = ? WHERE id = ?'
    );
    for (const r of needBackfill) {
      upd.run(
        buildContentHash(r.original_text),
        buildSearchText(r.original_text, r.edited_text),
        r.id
      );
    }
  }

  if (!customDbPath) {
    normalizePortablePaths();
  }

  return db;
}

function portableBasename(rawPath) {
  const cleaned = String(rawPath || '').replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]+/);
  return parts[parts.length - 1] || '';
}

function normalizePortablePaths() {
  const activeDb = getDb();
  let updatedAccounts = 0;
  let updatedPosts = 0;

  const accounts = activeDb
    .prepare('SELECT id, profile_dir FROM accounts')
    .all();
  const updAcc = activeDb.prepare(
    'UPDATE accounts SET profile_dir = ? WHERE id = ?'
  );
  for (const acc of accounts) {
    const rawDir = String(acc.profile_dir || '').replace(/[\\/]+$/, '');
    const folderName = portableBasename(rawDir);
    if (!folderName) continue;
    const expectedDir = path.join(PROFILES_DIR, folderName);
    if (path.resolve(rawDir) !== path.resolve(expectedDir)) {
      if (fs.existsSync(expectedDir) || !fs.existsSync(rawDir)) {
        updAcc.run(expectedDir, acc.id);
        updatedAccounts++;
      }
    }
  }

  const posts = activeDb
    .prepare(
      "SELECT id, images_json FROM posts WHERE images_json IS NOT NULL AND images_json != '' AND images_json != '[]'"
    )
    .all();
  const updPost = activeDb.prepare(
    'UPDATE posts SET images_json = ? WHERE id = ?'
  );
  for (const post of posts) {
    const imgs = safeJsonParse(post.images_json, null);
    if (!Array.isArray(imgs) || imgs.length === 0) continue;
    let changed = false;
    for (const img of imgs) {
      if (img && typeof img === 'object' && img.file) {
        const relParts = String(img.file).split(/[\\/]+/).filter(Boolean);
        const expectedPath = path.join(MEDIA_DIR, ...relParts);
        const curExists = Boolean(img.path && fs.existsSync(String(img.path)));
        const expectedExists = fs.existsSync(expectedPath);
        if (
          img.path !== expectedPath &&
          (expectedExists || (!curExists && /[\\/]/.test(String(img.file))))
        ) {
          img.path = expectedPath;
          changed = true;
        }
      }
    }
    if (changed) {
      updPost.run(JSON.stringify(imgs), post.id);
      updatedPosts++;
    }
  }

  return { updatedAccounts, updatedPosts };
}

function getDb() {
  if (!db) {
    return initDb();
  }
  return db;
}

function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

// --- Settings ---
function getAllSettings() {
  const rows = getDb().prepare('SELECT key, value FROM settings').all();
  const result = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    result[r.key] = r.value;
  }
  return result;
}

function setSettings(obj) {
  const stmt = getDb().prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null) {
      stmt.run(k, String(v));
    }
  }
  return getAllSettings();
}

// --- Logs ---
function addLog(level, category, message) {
  try {
    getDb()
      .prepare(
        'INSERT INTO logs (level, category, message, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(level || 'info', category || 'system', String(message), nowIso());
  } catch (err) {
    console.error('[addLog error]', err.message);
  }
}

function listLogs(limit = 100) {
  return getDb()
    .prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?')
    .all(limit);
}

function clearLogs() {
  getDb().prepare('DELETE FROM logs').run();
}

// --- Accounts ---
function hydrateAccount(row) {
  if (!row) return null;
  return {
    ...row,
    scanned_groups: safeJsonParse(row.groups_json || '[]', []),
  };
}

function listAccounts() {
  return getDb()
    .prepare('SELECT * FROM accounts ORDER BY id DESC')
    .all()
    .map(hydrateAccount);
}

function getAccountById(id) {
  return hydrateAccount(
    getDb().prepare('SELECT * FROM accounts WHERE id = ?').get(id)
  );
}

function createAccount({ name, role = 'both', profile_url = '', profile_dir = null }) {
  const createdAt = nowIso();
  const slug = `acc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const profileDir = profile_dir || path.join(PROFILES_DIR, slug);
  if (!fs.existsSync(profileDir)) {
    fs.mkdirSync(profileDir, { recursive: true });
  }
  const info = getDb()
    .prepare(
      'INSERT INTO accounts (name, role, profile_dir, profile_url, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(name, role, profileDir, profile_url, 'not_logged_in', createdAt);
  return getAccountById(info.lastInsertRowid);
}

function updateAccount(id, fields) {
  const existing = getAccountById(id);
  if (!existing) return null;
  const name = fields.name ?? existing.name;
  const role = fields.role ?? existing.role;
  const profile_url = fields.profile_url ?? existing.profile_url;
  const status = fields.status ?? existing.status;
  const last_checked_at =
    fields.last_checked_at !== undefined
      ? fields.last_checked_at
      : existing.last_checked_at;
  const groups_json =
    fields.groups_json !== undefined
      ? fields.groups_json
      : existing.groups_json || '[]';
  const groups_scanned_at =
    fields.groups_scanned_at !== undefined
      ? fields.groups_scanned_at
      : existing.groups_scanned_at || '';

  getDb()
    .prepare(
      'UPDATE accounts SET name = ?, role = ?, profile_url = ?, status = ?, last_checked_at = ?, groups_json = ?, groups_scanned_at = ? WHERE id = ?'
    )
    .run(
      name,
      role,
      profile_url,
      status,
      last_checked_at,
      groups_json,
      groups_scanned_at,
      id
    );
  return getAccountById(id);
}

function deleteAccount(id) {
  return getDb().prepare('DELETE FROM accounts WHERE id = ?').run(id);
}

// --- Sources ---
function listSources() {
  return getDb()
    .prepare(
      `SELECT s.*, a.name AS reader_account_name
       FROM sources s
       LEFT JOIN accounts a ON s.reader_account_id = a.id
       ORDER BY s.id DESC`
    )
    .all();
}

function getSourceById(id) {
  return getDb().prepare('SELECT * FROM sources WHERE id = ?').get(id);
}

function createSource({
  name,
  url,
  reader_account_id = null,
  max_posts_per_scan = 5,
  enabled = 1,
  scan_mode = 'latest',
  scan_date_from = '',
  scan_date_to = '',
}) {
  const info = getDb()
    .prepare(
      'INSERT INTO sources (name, url, reader_account_id, max_posts_per_scan, enabled, scan_mode, scan_date_from, scan_date_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      name,
      url,
      reader_account_id || null,
      Number(max_posts_per_scan) || 5,
      enabled ? 1 : 0,
      scan_mode || 'latest',
      scan_date_from || '',
      scan_date_to || '',
      nowIso()
    );
  return getSourceById(info.lastInsertRowid);
}

function updateSource(id, fields) {
  const existing = getSourceById(id);
  if (!existing) return null;
  const name = fields.name ?? existing.name;
  const url = fields.url ?? existing.url;
  const reader_account_id =
    fields.reader_account_id !== undefined
      ? fields.reader_account_id || null
      : existing.reader_account_id;
  const max_posts_per_scan =
    fields.max_posts_per_scan !== undefined
      ? Number(fields.max_posts_per_scan) || 5
      : existing.max_posts_per_scan;
  const enabled =
    fields.enabled !== undefined ? (fields.enabled ? 1 : 0) : existing.enabled;
  const scan_mode = fields.scan_mode ?? existing.scan_mode ?? 'latest';
  const scan_date_from =
    fields.scan_date_from !== undefined
      ? fields.scan_date_from || ''
      : existing.scan_date_from || '';
  const scan_date_to =
    fields.scan_date_to !== undefined
      ? fields.scan_date_to || ''
      : existing.scan_date_to || '';
  const last_scanned_at =
    fields.last_scanned_at !== undefined
      ? fields.last_scanned_at
      : existing.last_scanned_at;

  getDb()
    .prepare(
      'UPDATE sources SET name = ?, url = ?, reader_account_id = ?, max_posts_per_scan = ?, enabled = ?, scan_mode = ?, scan_date_from = ?, scan_date_to = ?, last_scanned_at = ? WHERE id = ?'
    )
    .run(
      name,
      url,
      reader_account_id,
      max_posts_per_scan,
      enabled,
      scan_mode,
      scan_date_from,
      scan_date_to,
      last_scanned_at,
      id
    );
  return getSourceById(id);
}

function deleteSource(id) {
  return getDb().prepare('DELETE FROM sources WHERE id = ?').run(id);
}

// --- Destinations ---
function normalizeShareGroupsJson(share_groups, share_groups_json) {
  if (Array.isArray(share_groups)) {
    return JSON.stringify(
      share_groups.map((s) => String(s || '').trim()).filter(Boolean)
    );
  }
  if (typeof share_groups_json === 'string') {
    const parsed = safeJsonParse(share_groups_json, null);
    if (Array.isArray(parsed)) {
      return JSON.stringify(
        parsed.map((s) => String(s || '').trim()).filter(Boolean)
      );
    }
  }
  return '[]';
}

function listDestinations() {
  return getDb()
    .prepare(
      `SELECT d.*, a.name AS account_name, a.status AS account_status
       FROM destinations d
       LEFT JOIN accounts a ON d.account_id = a.id
       ORDER BY d.id DESC`
    )
    .all()
    .map((d) => ({
      ...d,
      share_groups: safeJsonParse(d.share_groups_json || '[]', []),
    }));
}

function getDestinationById(id) {
  const row = getDb().prepare('SELECT * FROM destinations WHERE id = ?').get(id);
  if (!row) return null;
  return {
    ...row,
    share_groups: safeJsonParse(row.share_groups_json || '[]', []),
  };
}

function createDestination({
  name,
  type = 'profile',
  url = '',
  account_id,
  page_switch_name = '',
  footer_text = '',
  rewrite_mode = 'rule',
  enabled = 1,
  cooldown_minutes = 15,
  share_groups = null,
  share_groups_json = '[]',
}) {
  const groupsJson = normalizeShareGroupsJson(share_groups, share_groups_json);
  const info = getDb()
    .prepare(
      `INSERT INTO destinations (name, type, url, account_id, page_switch_name, footer_text, rewrite_mode, enabled, cooldown_minutes, share_groups_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name,
      type,
      url || '',
      Number(account_id),
      page_switch_name || '',
      footer_text || '',
      rewrite_mode || 'rule',
      enabled ? 1 : 0,
      Number(cooldown_minutes) || 15,
      groupsJson,
      nowIso()
    );
  return getDestinationById(info.lastInsertRowid);
}

function updateDestination(id, fields) {
  const existing = getDestinationById(id);
  if (!existing) return null;
  const name = fields.name ?? existing.name;
  const type = fields.type ?? existing.type;
  const url = fields.url ?? existing.url;
  const account_id =
    fields.account_id !== undefined
      ? Number(fields.account_id)
      : existing.account_id;
  const page_switch_name = fields.page_switch_name ?? existing.page_switch_name;
  const footer_text = fields.footer_text ?? existing.footer_text;
  const rewrite_mode = fields.rewrite_mode ?? existing.rewrite_mode;
  const enabled =
    fields.enabled !== undefined ? (fields.enabled ? 1 : 0) : existing.enabled;
  const cooldown_minutes =
    fields.cooldown_minutes !== undefined
      ? Number(fields.cooldown_minutes) || 15
      : existing.cooldown_minutes;
  const share_groups_json =
    fields.share_groups !== undefined || fields.share_groups_json !== undefined
      ? normalizeShareGroupsJson(fields.share_groups, fields.share_groups_json)
      : existing.share_groups_json || '[]';
  const last_posted_at =
    fields.last_posted_at !== undefined
      ? fields.last_posted_at
      : existing.last_posted_at;

  getDb()
    .prepare(
      `UPDATE destinations
       SET name = ?, type = ?, url = ?, account_id = ?, page_switch_name = ?, footer_text = ?, rewrite_mode = ?, enabled = ?, cooldown_minutes = ?, share_groups_json = ?, last_posted_at = ?
       WHERE id = ?`
    )
    .run(
      name,
      type,
      url,
      account_id,
      page_switch_name,
      footer_text,
      rewrite_mode,
      enabled,
      cooldown_minutes,
      share_groups_json,
      last_posted_at,
      id
    );
  return getDestinationById(id);
}

function deleteDestination(id) {
  return getDb().prepare('DELETE FROM destinations WHERE id = ?').run(id);
}

// --- Posts ---
function stripAccentsLower(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function buildContentHash(text) {
  const norm = stripAccentsLower(text)
    .replace(/#[\w]+/g, ' ')
    .replace(
      /(?:lh|lien he|zalo|call|sdt|dt)\s*[:.\-]?\s*(?:0|\+?84)[\d\s.\-]{8,13}.*$/gm,
      ' '
    )
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 140);
  return crypto.createHash('sha256').update(norm).digest('hex');
}

function buildSearchText(orig, edited) {
  return stripAccentsLower(`${orig || ''} ${edited || ''}`)
    .replace(/\s+/g, ' ')
    .trim();
}

function getPostByExternalKey(externalKey) {
  return getDb()
    .prepare('SELECT * FROM posts WHERE external_key = ?')
    .get(externalKey);
}

function getPostByContentHash(contentHash) {
  if (!contentHash) return null;
  return getDb()
    .prepare('SELECT * FROM posts WHERE content_hash = ? LIMIT 1')
    .get(contentHash);
}

function getTodayPostByKeyOrHash(
  externalKey,
  contentHash,
  todayYmd,
  startIso,
  endIso
) {
  return getDb()
    .prepare(
      `SELECT * FROM posts
       WHERE source_id IS NOT NULL
         AND ((post_date != '' AND post_date = ?) OR (post_date = '' AND scraped_at >= ? AND scraped_at <= ?))
         AND (external_key = ? OR (content_hash != '' AND content_hash = ?))
       LIMIT 1`
    )
    .get(todayYmd, startIso, endIso, externalKey || '', contentHash || '');
}

function getPostByKeyOrHashOnDate(externalKey, contentHash, targetYmd) {
  const key = externalKey || '';
  return getDb()
    .prepare(
      `SELECT * FROM posts
       WHERE source_id IS NOT NULL
         AND post_date = ?
         AND (external_key IN (?, ?, ?) OR (content_hash != '' AND content_hash = ?))
       LIMIT 1`
    )
    .get(
      targetYmd || '',
      key,
      `${key}#date:${targetYmd || ''}`,
      `${key}#today:${targetYmd || ''}`,
      contentHash || ''
    );
}

function getPostById(id) {
  return getDb().prepare('SELECT * FROM posts WHERE id = ?').get(id);
}

function createPost({
  source_id = null,
  external_key,
  source_url = '',
  original_text = '',
  edited_text = '',
  images_json = '[]',
  status = 'pending',
  is_saved = 0,
  post_date = '',
}) {
  const ts = nowIso();
  const contentHash = buildContentHash(original_text);
  const searchText = buildSearchText(original_text, edited_text);
  const info = getDb()
    .prepare(
      `INSERT INTO posts (source_id, external_key, source_url, original_text, edited_text, images_json, status, is_saved, post_date, content_hash, search_text, scraped_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      source_id,
      external_key,
      source_url,
      original_text,
      edited_text,
      images_json,
      status,
      is_saved ? 1 : 0,
      post_date || '',
      contentHash,
      searchText,
      ts,
      ts
    );
  return getPostById(info.lastInsertRowid);
}

function updatePost(id, fields) {
  const existing = getPostById(id);
  if (!existing) return null;
  const edited_text = fields.edited_text ?? existing.edited_text;
  const images_json = fields.images_json ?? existing.images_json;
  const status = fields.status ?? existing.status;
  const is_saved =
    fields.is_saved !== undefined
      ? fields.is_saved
        ? 1
        : 0
      : existing.is_saved || 0;
  const post_date =
    fields.post_date !== undefined ? fields.post_date : existing.post_date || '';
  const repost_count =
    fields.repost_count !== undefined
      ? Number(fields.repost_count) || 0
      : existing.repost_count || 0;
  const last_reposted_at =
    fields.last_reposted_at !== undefined
      ? fields.last_reposted_at
      : existing.last_reposted_at || '';
  const contentHash =
    existing.content_hash || buildContentHash(existing.original_text);
  const searchText = buildSearchText(existing.original_text, edited_text);

  getDb()
    .prepare(
      'UPDATE posts SET edited_text = ?, images_json = ?, status = ?, is_saved = ?, post_date = ?, repost_count = ?, last_reposted_at = ?, content_hash = ?, search_text = ?, updated_at = ? WHERE id = ?'
    )
    .run(
      edited_text,
      images_json,
      status,
      is_saved,
      post_date,
      repost_count,
      last_reposted_at,
      contentHash,
      searchText,
      nowIso(),
      id
    );
  return getPostById(id);
}

function deletePost(id) {
  return getDb().prepare('DELETE FROM posts WHERE id = ?').run(id);
}

function bulkDeletePosts(ids) {
  const cleanIds = (Array.isArray(ids) ? ids : [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  if (cleanIds.length === 0) return 0;
  const placeholders = cleanIds.map(() => '?').join(',');
  const info = getDb()
    .prepare(`DELETE FROM posts WHERE id IN (${placeholders})`)
    .run(...cleanIds);
  return info.changes || 0;
}

function bulkSetSaved(ids, isSaved) {
  const cleanIds = (Array.isArray(ids) ? ids : [])
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  if (cleanIds.length === 0) return 0;
  const placeholders = cleanIds.map(() => '?').join(',');
  const info = getDb()
    .prepare(
      `UPDATE posts SET is_saved = ?, updated_at = ? WHERE id IN (${placeholders})`
    )
    .run(isSaved ? 1 : 0, nowIso(), ...cleanIds);
  return info.changes || 0;
}

function cleanupNonBdsAndNoImagePosts(isBdsFn) {
  const rows = getDb()
    .prepare('SELECT id, original_text, images_json FROM posts')
    .all();
  const toDelete = [];
  let deletedNoImage = 0;
  let deletedNonBds = 0;

  for (const r of rows) {
    const imgs = safeJsonParse(r.images_json || '[]', []);
    if (!Array.isArray(imgs) || imgs.length === 0) {
      toDelete.push(r.id);
      deletedNoImage++;
      continue;
    }
    if (typeof isBdsFn === 'function' && !isBdsFn(r.original_text || '')) {
      toDelete.push(r.id);
      deletedNonBds++;
    }
  }

  const totalDeleted = bulkDeletePosts(toDelete);
  return { deletedNoImage, deletedNonBds, totalDeleted };
}

function listPosts({
  status = null,
  saved = 'all',
  search = '',
  area = 'all',
  todayOnly = false,
  limit = 50,
  offset = 0,
  returnTotal = false,
} = {}) {
  const where = [];
  const params = [];

  if (status && status !== 'all') {
    where.push('p.status = ?');
    params.push(status);
  }
  if (saved === 'saved' || saved === '1') {
    where.push('p.is_saved = 1');
  } else if (saved === 'unsaved' || saved === '0') {
    where.push('p.is_saved = 0');
  }
  if (todayOnly) {
    const { todayYmd, startIso, endIso } = getLocalDayBoundsIso();
    where.push(
      "p.source_id IS NOT NULL AND ((p.scraped_at >= ? AND p.scraped_at <= ?) OR (p.post_date != '' AND p.post_date = ?))"
    );
    params.push(startIso, endIso, todayYmd);
  }
  if (area && area !== 'all') {
    if (area === 'phuoc_hai') {
      where.push('p.search_text LIKE ?');
      params.push('%phuoc hai%');
    } else if (area === 'dat_do') {
      where.push('p.search_text LIKE ? AND p.search_text NOT LIKE ?');
      params.push('%dat do%', '%phuoc hai%');
    } else if (area === 'other') {
      where.push('p.search_text NOT LIKE ? AND p.search_text NOT LIKE ?');
      params.push('%phuoc hai%', '%dat do%');
    } else {
      const areaKw = area.replace(/_/g, ' ');
      where.push('p.search_text LIKE ?');
      params.push(`%${areaKw}%`);
    }
  }
  if (search && search.trim()) {
    const tokens = stripAccentsLower(search)
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const tok of tokens) {
      where.push('p.search_text LIKE ?');
      params.push(`%${tok}%`);
    }
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = getDb()
    .prepare(
      `SELECT p.*, s.name AS source_name
       FROM posts p
       LEFT JOIN sources s ON p.source_id = s.id
       ${whereSql}
       ORDER BY p.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, Number(limit) || 50, Number(offset) || 0);

  const jobsStmt = getDb().prepare(
    `SELECT j.*, d.name AS destination_name, d.type AS destination_type
     FROM post_jobs j
     LEFT JOIN destinations d ON j.destination_id = d.id
     WHERE j.post_id = ?
     ORDER BY j.id ASC`
  );

  const items = rows.map((p) => ({
    ...p,
    images: safeJsonParse(p.images_json, []),
    jobs: jobsStmt.all(p.id),
  }));

  if (!returnTotal) return items;

  const total = getDb()
    .prepare(`SELECT COUNT(*) AS c FROM posts p ${whereSql}`)
    .get(...params).c;
  return { items, total };
}

// --- Post Jobs ---
function getJobById(id) {
  return getDb().prepare('SELECT * FROM post_jobs WHERE id = ?').get(id);
}

function createOrGetJob({
  post_id,
  destination_id,
  final_text,
  forceReset = false,
}) {
  const existing = getDb()
    .prepare(
      'SELECT * FROM post_jobs WHERE post_id = ? AND destination_id = ?'
    )
    .get(post_id, destination_id);
  if (existing) {
    if (
      forceReset ||
      existing.status === 'failed' ||
      existing.status === 'paused_checkpoint'
    ) {
      getDb()
        .prepare(
          'UPDATE post_jobs SET final_text = ?, status = ?, error_message = ? WHERE id = ?'
        )
        .run(final_text, 'queued', '', existing.id);
      return getJobById(existing.id);
    }
    return existing;
  }
  const info = getDb()
    .prepare(
      `INSERT INTO post_jobs (post_id, destination_id, final_text, status, created_at)
       VALUES (?, ?, ?, 'queued', ?)`
    )
    .run(post_id, destination_id, final_text, nowIso());
  return getJobById(info.lastInsertRowid);
}

function updateJob(id, fields) {
  const existing = getJobById(id);
  if (!existing) return null;
  const final_text = fields.final_text ?? existing.final_text;
  const status = fields.status ?? existing.status;
  const error_message =
    fields.error_message !== undefined
      ? fields.error_message
      : existing.error_message;
  const attempts =
    fields.attempts !== undefined ? fields.attempts : existing.attempts;
  const finished_at =
    fields.finished_at !== undefined
      ? fields.finished_at
      : existing.finished_at;

  getDb()
    .prepare(
      'UPDATE post_jobs SET final_text = ?, status = ?, error_message = ?, attempts = ?, finished_at = ? WHERE id = ?'
    )
    .run(final_text, status, error_message, attempts, finished_at, id);
  return getJobById(id);
}

function deleteJob(id) {
  return getDb().prepare('DELETE FROM post_jobs WHERE id = ?').run(id);
}

function clearQueuedJobs() {
  const info = getDb()
    .prepare("DELETE FROM post_jobs WHERE status = 'queued'")
    .run();
  return info.changes || 0;
}

function resetRunningJobsToQueued() {
  const info = getDb()
    .prepare("UPDATE post_jobs SET status = 'queued' WHERE status = 'running'")
    .run();
  return info.changes || 0;
}

// --- Task Runs (Persistence & Recovery) ---
function createTaskRun({
  task_key = '',
  type,
  label,
  account_id = null,
  payload = {},
  status = 'queued',
  progress = '',
}) {
  const ts = nowIso();
  const info = getDb()
    .prepare(
      `INSERT INTO task_runs (task_key, type, label, account_id, payload_json, status, progress, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      task_key || '',
      type || 'task',
      label || 'Tác vụ',
      account_id ? Number(account_id) : null,
      JSON.stringify(payload || {}),
      status || 'queued',
      progress || '',
      ts,
      ts
    );
  return getTaskRunById(info.lastInsertRowid);
}

function getTaskRunById(id) {
  return getDb().prepare('SELECT * FROM task_runs WHERE id = ?').get(id);
}

function updateTaskRun(id, fields = {}) {
  const existing = getTaskRunById(id);
  if (!existing) return null;
  const payload_json =
    fields.payload !== undefined
      ? JSON.stringify(fields.payload || {})
      : fields.payload_json ?? existing.payload_json;
  const status = fields.status ?? existing.status;
  const progress = fields.progress ?? existing.progress;
  const error_message = fields.error_message ?? existing.error_message;
  const started_at =
    fields.started_at !== undefined ? fields.started_at : existing.started_at;
  const finished_at =
    fields.finished_at !== undefined ? fields.finished_at : existing.finished_at;

  getDb()
    .prepare(
      `UPDATE task_runs
       SET payload_json = ?, status = ?, progress = ?, error_message = ?, started_at = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      payload_json,
      status,
      progress,
      error_message,
      started_at,
      finished_at,
      nowIso(),
      id
    );
  return getTaskRunById(id);
}

function findActiveTaskRunByKey(taskKey) {
  if (!taskKey) return null;
  return getDb()
    .prepare(
      `SELECT * FROM task_runs
       WHERE task_key = ? AND task_key != '' AND status IN ('queued', 'running', 'paused', 'paused_auth')
       LIMIT 1`
    )
    .get(taskKey);
}

function listActiveTaskRuns() {
  return getDb()
    .prepare(
      `SELECT * FROM task_runs
       WHERE status IN ('queued', 'running', 'paused', 'paused_auth')
       ORDER BY id ASC`
    )
    .all();
}

function listRecentTaskRuns(limit = 15) {
  return getDb()
    .prepare(
      `SELECT * FROM task_runs
       WHERE status IN ('done', 'failed', 'cancelled')
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(Number(limit) || 15);
}

function reassignJobToDestination(jobId, targetDestId, finalText) {
  const job = getJobById(jobId);
  if (!job) return null;
  const destId = Number(targetDestId);
  if (job.destination_id === destId) {
    return updateJob(job.id, {
      final_text: finalText,
      status: 'queued',
      error_message: '',
    });
  }
  const existing = getDb()
    .prepare('SELECT * FROM post_jobs WHERE post_id = ? AND destination_id = ?')
    .get(job.post_id, destId);
  if (existing) {
    updateJob(existing.id, {
      final_text: finalText,
      status: 'queued',
      error_message: '',
    });
    deleteJob(job.id);
    return getJobById(existing.id);
  }
  getDb()
    .prepare(
      "UPDATE post_jobs SET destination_id = ?, final_text = ?, status = 'queued', error_message = '' WHERE id = ?"
    )
    .run(destId, finalText, job.id);
  return getJobById(job.id);
}

function listJobs({ status = null, limit = 100 } = {}) {
  let whereSql = '';
  const params = [];
  if (status === 'failed_all') {
    whereSql = "WHERE j.status IN ('failed', 'paused_checkpoint')";
  } else if (status && status !== 'all') {
    whereSql = 'WHERE j.status = ?';
    params.push(status);
  }
  const orderSql =
    status === 'queued'
      ? 'ORDER BY CASE WHEN j.sort_order > 0 THEN 0 ELSE 1 END, j.sort_order ASC, j.id ASC'
      : 'ORDER BY j.id DESC';
  const rows = getDb()
    .prepare(
      `SELECT j.*, d.name AS destination_name, d.type AS destination_type,
              p.source_url, p.images_json, p.repost_count, p.is_saved, p.post_date
       FROM post_jobs j
       LEFT JOIN destinations d ON j.destination_id = d.id
       LEFT JOIN posts p ON j.post_id = p.id
       ${whereSql}
       ${orderSql}
       LIMIT ?`
    )
    .all(...params, Number(limit) || 100);
  return rows.map((r) => ({
    ...r,
    image_count: safeJsonParse(r.images_json, []).length,
  }));
}

function shuffleQueuedJobs() {
  const d = getDb();
  const rows = d
    .prepare(
      "SELECT id FROM post_jobs WHERE status = 'queued' ORDER BY CASE WHEN sort_order > 0 THEN 0 ELSE 1 END, sort_order ASC, id ASC"
    )
    .all();
  if (rows.length < 2) {
    return { shuffledCount: rows.length, order: rows.map((r) => r.id) };
  }
  const orig = rows.map((r) => r.id);
  const ids = [...orig];
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  if (ids.every((id, idx) => id === orig[idx])) {
    [ids[0], ids[1]] = [ids[1], ids[0]];
  }
  const upd = d.prepare('UPDATE post_jobs SET sort_order = ? WHERE id = ?');
  d.exec('BEGIN');
  try {
    ids.forEach((id, idx) => upd.run(idx + 1, id));
    d.exec('COMMIT');
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
  return { shuffledCount: ids.length, order: ids };
}

function getDashboardStats() {
  const d = getDb();
  const totalPosts = d.prepare('SELECT COUNT(*) AS c FROM posts').get().c;
  const savedPosts = d
    .prepare('SELECT COUNT(*) AS c FROM posts WHERE is_saved = 1')
    .get().c;
  const { todayYmd, startIso, endIso } = getLocalDayBoundsIso();
  const todayPosts = d
    .prepare(
      "SELECT COUNT(*) AS c FROM posts WHERE source_id IS NOT NULL AND ((scraped_at >= ? AND scraped_at <= ?) OR (post_date != '' AND post_date = ?))"
    )
    .get(startIso, endIso, todayYmd).c;
  const unpostedPosts = d
    .prepare("SELECT COUNT(*) AS c FROM posts WHERE status != 'posted'")
    .get().c;
  const pendingPosts = d
    .prepare("SELECT COUNT(*) AS c FROM posts WHERE status = 'pending'")
    .get().c;
  const queuedJobs = d
    .prepare("SELECT COUNT(*) AS c FROM post_jobs WHERE status = 'queued'")
    .get().c;
  const successJobs = d
    .prepare("SELECT COUNT(*) AS c FROM post_jobs WHERE status = 'success'")
    .get().c;
  const failedJobs = d
    .prepare(
      "SELECT COUNT(*) AS c FROM post_jobs WHERE status IN ('failed', 'paused_checkpoint')"
    )
    .get().c;
  const readyAccounts = d
    .prepare("SELECT COUNT(*) AS c FROM accounts WHERE status = 'logged_in'")
    .get().c;
  const totalAccounts = d.prepare('SELECT COUNT(*) AS c FROM accounts').get().c;
  const queuedVideos = d
    .prepare("SELECT COUNT(*) AS c FROM video_items WHERE status = 'queued'")
    .get().c;
  const postedVideos = d
    .prepare("SELECT COUNT(*) AS c FROM video_items WHERE status = 'posted'")
    .get().c;

  return {
    totalPosts,
    savedPosts,
    todayPosts,
    unpostedPosts,
    pendingPosts,
    queuedJobs,
    successJobs,
    failedJobs,
    readyAccounts,
    totalAccounts,
    queuedVideos,
    postedVideos,
  };
}

function parseTimeSlots(slotsInput) {
  const raw = Array.isArray(slotsInput)
    ? slotsInput
    : String(slotsInput || '').split(/[,;]/);
  const valid = [];
  for (const item of raw) {
    const m = String(item || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      valid.push(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    }
  }
  const uniq = Array.from(new Set(valid)).sort();
  return uniq.length > 0 ? uniq : ['11:30', '20:00'];
}

function hydrateVideoItem(row) {
  if (!row) return row;
  return {
    ...row,
    has_thumbnail: Boolean(row.thumbnail_path && fs.existsSync(row.thumbnail_path)),
    fb_page_urls: safeJsonParse(row.fb_page_urls_json || '[]', []),
    fb_pages_status: safeJsonParse(row.fb_pages_status_json || '{}', {}),
  };
}

function listVideoItems({ accountId = null, status = 'all', limit = 500 } = {}) {
  const where = [];
  const params = [];
  if (accountId) {
    where.push('v.account_id = ?');
    params.push(Number(accountId));
  }
  if (status && status !== 'all') {
    if (status === 'failed_all') {
      where.push("v.status IN ('failed', 'partial', 'paused_auth')");
    } else {
      where.push('v.status = ?');
      params.push(status);
    }
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT v.*, a.name AS account_name
       FROM video_items v
       LEFT JOIN accounts a ON a.id = v.account_id
       ${whereSql}
       ORDER BY
         CASE
           WHEN v.status = 'queued' THEN 0
           WHEN v.status = 'paused_auth' THEN 1
           WHEN v.status = 'partial' THEN 2
           WHEN v.status = 'failed' THEN 3
           ELSE 4
         END,
         v.scheduled_at ASC,
         v.sort_order ASC,
         v.id ASC
       LIMIT ?`
    )
    .all(...params, Number(limit) || 500);
  return rows.map(hydrateVideoItem);
}

function getVideoItemById(id) {
  const row = db
    .prepare(
      `SELECT v.*, a.name AS account_name
       FROM video_items v
       LEFT JOIN accounts a ON a.id = v.account_id
       WHERE v.id = ?`
    )
    .get(Number(id));
  return hydrateVideoItem(row);
}

function getVideoItemByFilePath(accountId, filePath) {
  const row = db
    .prepare('SELECT * FROM video_items WHERE account_id = ? AND file_path = ?')
    .get(Number(accountId), String(filePath || ''));
  return hydrateVideoItem(row);
}

function normalizeFbPageUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    u.protocol = 'https:';
    if (u.hostname.toLowerCase() === 'facebook.com' || u.hostname.toLowerCase() === 'm.facebook.com') {
      u.hostname = 'www.facebook.com';
    } else {
      u.hostname = u.hostname.toLowerCase();
    }
    const cleanedPath = u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${u.hostname}${cleanedPath}${u.search}`;
  } catch {
    return s.replace(/^http:\/\//i, 'https://').replace(/\/+$/, '');
  }
}

function getVideoVariantForAccount(sourceVideoId, accountId, targetPageUrl = '') {
  const norm = normalizeFbPageUrl(targetPageUrl);
  const row = db
    .prepare(
      'SELECT * FROM video_items WHERE source_video_id = ? AND account_id = ? AND target_page_url = ? LIMIT 1'
    )
    .get(Number(sourceVideoId), Number(accountId), norm);
  return hydrateVideoItem(row);
}

function clearSpreadVideoItems(accountId = null) {
  const info = accountId
    ? db.prepare('DELETE FROM video_items WHERE source_video_id IS NOT NULL AND account_id = ?').run(Number(accountId))
    : db.prepare('DELETE FROM video_items WHERE source_video_id IS NOT NULL').run();
  return info.changes || 0;
}

function createVideoItem(data) {
  const ts = nowIso();
  const pageUrlsJson = Array.isArray(data.fb_page_urls)
    ? JSON.stringify(data.fb_page_urls)
    : data.fb_page_urls_json || '[]';
  const info = db
    .prepare(
      `INSERT INTO video_items (
         account_id, title, caption, file_path, file_name, file_size, thumbnail_path,
         source_video_id, target_page_url, is_variant, needs_variant, sort_order,
         post_tiktok, post_fb_profile, post_youtube, fb_page_urls_json, scheduled_at,
         status, tiktok_status, fb_profile_status, youtube_status, fb_pages_status_json,
         error_message, posted_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      Number(data.account_id),
      data.title || '',
      data.caption || '',
      data.file_path,
      data.file_name || path.basename(data.file_path || ''),
      Number(data.file_size) || 0,
      data.thumbnail_path || '',
      data.source_video_id ? Number(data.source_video_id) : null,
      data.target_page_url || '',
      data.is_variant ? 1 : 0,
      data.needs_variant ? 1 : 0,
      Number(data.sort_order) || 0,
      data.post_tiktok === 0 || data.post_tiktok === false ? 0 : 1,
      data.post_fb_profile === 0 || data.post_fb_profile === false ? 0 : 1,
      data.post_youtube === 0 || data.post_youtube === false ? 0 : 1,
      pageUrlsJson,
      data.scheduled_at || '',
      data.status || 'queued',
      data.tiktok_status || 'pending',
      data.fb_profile_status || 'pending',
      data.youtube_status || 'pending',
      data.fb_pages_status_json || '{}',
      data.error_message || '',
      data.posted_at || '',
      ts,
      ts
    );
  return getVideoItemById(info.lastInsertRowid);
}

function updateVideoItem(id, patch) {
  const allowed = [
    'account_id',
    'title',
    'caption',
    'file_path',
    'file_name',
    'file_size',
    'thumbnail_path',
    'source_video_id',
    'target_page_url',
    'is_variant',
    'needs_variant',
    'sort_order',
    'post_tiktok',
    'post_fb_profile',
    'post_youtube',
    'fb_page_urls_json',
    'scheduled_at',
    'status',
    'tiktok_status',
    'fb_profile_status',
    'youtube_status',
    'fb_pages_status_json',
    'error_message',
    'posted_at',
  ];
  const sets = [];
  const vals = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      sets.push(`${key} = ?`);
      vals.push(patch[key]);
    }
  }
  if (Array.isArray(patch.fb_page_urls)) {
    sets.push('fb_page_urls_json = ?');
    vals.push(JSON.stringify(patch.fb_page_urls));
  }
  if (patch.fb_pages_status && typeof patch.fb_pages_status === 'object') {
    sets.push('fb_pages_status_json = ?');
    vals.push(JSON.stringify(patch.fb_pages_status));
  }
  if (sets.length === 0) return getVideoItemById(id);
  sets.push('updated_at = ?');
  vals.push(nowIso());
  vals.push(Number(id));
  db.prepare(`UPDATE video_items SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  return getVideoItemById(id);
}

function deleteVideoItem(id) {
  db.prepare('DELETE FROM video_items WHERE id = ?').run(Number(id));
}

function bulkDeleteVideoItems(ids) {
  const clean = (ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (clean.length === 0) return 0;
  const placeholders = clean.map(() => '?').join(',');
  const info = db.prepare(`DELETE FROM video_items WHERE id IN (${placeholders})`).run(...clean);
  return info.changes || 0;
}

function getDueVideoItems(referenceIso = nowIso()) {
  const rows = db
    .prepare(
      `SELECT v.*, a.name AS account_name
       FROM video_items v
       LEFT JOIN accounts a ON a.id = v.account_id
       WHERE v.status = 'queued' AND v.scheduled_at != '' AND v.scheduled_at <= ?
       ORDER BY v.scheduled_at ASC, v.sort_order ASC, v.id ASC`
    )
    .all(referenceIso);
  return rows.map(hydrateVideoItem);
}

function assignVideoScheduleSlots({
  accountId = null,
  slots = ['11:30', '20:00'],
  startDate = null,
  jitterMin = 0,
  onlyUnscheduled = false,
} = {}) {
  const cleanSlots = parseTimeSlots(slots);
  const where = ["status = 'queued'"];
  const params = [];
  if (accountId) {
    where.push('account_id = ?');
    params.push(Number(accountId));
  }
  if (onlyUnscheduled) {
    where.push("(scheduled_at IS NULL OR scheduled_at = '')");
  }
  const rows = db
    .prepare(
      `SELECT * FROM video_items WHERE ${where.join(' AND ')} ORDER BY sort_order ASC, id ASC`
    )
    .all(...params);

  const baseDate = startDate ? new Date(startDate) : new Date();
  const minMs = startDate ? baseDate.getTime() : baseDate.getTime() + 60 * 1000;
  const maxJitter = Math.max(0, Math.min(30, Number(jitterMin) || 0));

  let startTimeMs = minMs;
  if (onlyUnscheduled) {
    const maxRow = db
      .prepare(
        accountId
          ? "SELECT MAX(scheduled_at) AS max_sched FROM video_items WHERE status = 'queued' AND account_id = ? AND scheduled_at != ''"
          : "SELECT MAX(scheduled_at) AS max_sched FROM video_items WHERE status = 'queued' AND scheduled_at != ''"
      )
      .get(...(accountId ? [Number(accountId)] : []));
    if (maxRow?.max_sched) {
      const parsedMax = new Date(maxRow.max_sched).getTime();
      if (!Number.isNaN(parsedMax) && parsedMax >= startTimeMs) {
        startTimeMs = parsedMax + 60 * 1000;
      }
    }
  }

  const cursorDay = new Date(startTimeMs);
  cursorDay.setHours(0, 0, 0, 0);

  let dayOffset = 0;
  let slotIdx = 0;
  const upd = db.prepare('UPDATE video_items SET scheduled_at = ?, updated_at = ? WHERE id = ?');
  const updatedItems = [];

  for (const row of rows) {
    let slotDate = null;
    while (!slotDate) {
      const d = new Date(cursorDay);
      d.setDate(cursorDay.getDate() + dayOffset);
      const [hh, mm] = cleanSlots[slotIdx].split(':').map(Number);
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() >= startTimeMs) {
        slotDate = d;
      }
      slotIdx++;
      if (slotIdx >= cleanSlots.length) {
        slotIdx = 0;
        dayOffset++;
      }
    }
    if (maxJitter > 0) {
      const deltaMin = Math.floor(Math.random() * (maxJitter * 2 + 1)) - maxJitter;
      slotDate = new Date(slotDate.getTime() + deltaMin * 60 * 1000);
    }
    const iso = slotDate.toISOString();
    upd.run(iso, nowIso(), row.id);
    updatedItems.push(getVideoItemById(row.id));
  }

  return { updatedCount: updatedItems.length, slots: cleanSlots, items: updatedItems };
}

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  PROFILES_DIR,
  MEDIA_DIR,
  DB_PATH,
  initDb,
  getDb,
  closeDb,
  getAllSettings,
  setSettings,
  addLog,
  listLogs,
  clearLogs,
  listAccounts,
  getAccountById,
  createAccount,
  updateAccount,
  deleteAccount,
  listSources,
  getSourceById,
  createSource,
  updateSource,
  deleteSource,
  listDestinations,
  getDestinationById,
  createDestination,
  updateDestination,
  deleteDestination,
  getPostByExternalKey,
  getPostByContentHash,
  getTodayPostByKeyOrHash,
  getPostByKeyOrHashOnDate,
  getLocalDayBoundsIso,
  buildContentHash,
  buildSearchText,
  getPostById,
  createPost,
  updatePost,
  deletePost,
  bulkDeletePosts,
  bulkSetSaved,
  cleanupNonBdsAndNoImagePosts,
  listPosts,
  getJobById,
  createOrGetJob,
  updateJob,
  deleteJob,
  clearQueuedJobs,
  resetRunningJobsToQueued,
  createTaskRun,
  getTaskRunById,
  updateTaskRun,
  findActiveTaskRunByKey,
  listActiveTaskRuns,
  listRecentTaskRuns,
  reassignJobToDestination,
  listJobs,
  shuffleQueuedJobs,
  getDashboardStats,
  parseTimeSlots,
  listVideoItems,
  getVideoItemById,
  getVideoItemByFilePath,
  getVideoVariantForAccount,
  clearSpreadVideoItems,
  normalizeFbPageUrl,
  createVideoItem,
  updateVideoItem,
  deleteVideoItem,
  bulkDeleteVideoItems,
  getDueVideoItems,
  assignVideoScheduleSlots,
  portableBasename,
  normalizePortablePaths,
  safeJsonParse,
};
