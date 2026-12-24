const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');
const { chromium } = require('playwright');
const db = require('./db');
const browserManager = require('./browserManager');

const ROOT_DIR = db.ROOT_DIR;
const MIGRATION_DIR = path.join(ROOT_DIR, 'migration');

const EXCLUDED_PROFILE_DIRS = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GPUPersistentCache',
  'BrowserMetrics',
  'Crashpad',
  'Safe Browsing',
  'CacheStorage',
  'ScriptCache',
  'OptimizationGuideModelsManifest',
  'OptimizationGuidePredictionModels',
  'OptGuideOnDeviceModel',
  'component_crx_cache',
  'extensions_crx_cache',
]);

const EXCLUDED_PROFILE_FILES = new Set([
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'lockfile',
]);

function formatYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] || '';
  let zipPath = '';
  let rootName = 'FB_Repost_Studio';
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--zip' && args[i + 1]) {
      zipPath = args[i + 1];
      i++;
    } else if (args[i] === '--root-name' && args[i + 1]) {
      rootName = args[i + 1];
      i++;
    }
  }
  return { cmd, zipPath, rootName };
}

function filterFacebookCookies(cookies) {
  return (cookies || []).filter((c) => {
    const d = String(c.domain || '').toLowerCase();
    return (
      d.includes('facebook.com') ||
      d.includes('fb.com') ||
      d.includes('messenger.com')
    );
  });
}

function hasSessionCookies(cookies) {
  const names = new Set((cookies || []).map((c) => c.name));
  return names.has('c_user') && names.has('xs');
}

async function extractCookiesForProfile(profileDir) {
  if (!profileDir || !fs.existsSync(profileDir)) {
    return [];
  }

  const readOnce = async (headless) => {
    const launchOpts = {
      headless,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-default-browser-check',
      ],
    };
    let context;
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        ...launchOpts,
        channel: 'chrome',
      });
    } catch {
      context = await chromium.launchPersistentContext(profileDir, launchOpts);
    }
    try {
      if (!headless) {
        await new Promise((r) => setTimeout(r, 800));
      }
      const all = await context.cookies();
      return filterFacebookCookies(all);
    } finally {
      await context.close().catch(() => {});
    }
  };

  let fbCookies = await readOnce(true).catch(() => []);
  if (!hasSessionCookies(fbCookies)) {
    const retryCookies = await readOnce(false).catch(() => []);
    if (retryCookies.length > fbCookies.length || hasSessionCookies(retryCookies)) {
      fbCookies = retryCookies;
    }
  }
  return fbCookies;
}

function copyProfileSanitized(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });

  const walk = (curSrc, curDst, relPrefix = '') => {
    const entries = fs.readdirSync(curSrc, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const sPath = path.join(curSrc, entry.name);
      const dPath = path.join(curDst, entry.name);

      if (entry.isDirectory()) {
        if (EXCLUDED_PROFILE_DIRS.has(entry.name)) continue;
        fs.mkdirSync(dPath, { recursive: true });
        walk(sPath, dPath, rel);
      } else {
        if (EXCLUDED_PROFILE_FILES.has(entry.name)) continue;
        const relNorm = rel.replace(/\\/g, '/');
        if (
          relNorm === 'Default/Network/Cookies' ||
          relNorm === 'Default/Network/Cookies-journal'
        ) {
          continue;
        }
        fs.copyFileSync(sPath, dPath);
      }
    }
  };

  walk(srcDir, dstDir, '');

  const localStatePath = path.join(dstDir, 'Local State');
  if (fs.existsSync(localStatePath)) {
    try {
      const raw = fs.readFileSync(localStatePath, 'utf8');
      const json = JSON.parse(raw);
      if (json && typeof json === 'object' && 'os_crypt' in json) {
        delete json.os_crypt;
        fs.writeFileSync(localStatePath, JSON.stringify(json), 'utf8');
      }
    } catch {
      // ignore malformed Local State
    }
  }
}

function countFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countFilesRecursive(full);
    } else {
      count++;
    }
  }
  return count;
}

async function runExport(customZipPath, rootName = 'FB_Repost_Studio') {
  const zipPath = path.resolve(
    customZipPath ||
      path.join(
        path.dirname(ROOT_DIR),
        `Tool_Dang_Bai_Chuyen_May_${formatYmd()}.zip`
      )
  );

  const parentStaging = path.join(
    path.dirname(ROOT_DIR),
    `_tmp_export_tool_${Date.now()}`
  );
  const stagingRoot = path.join(parentStaging, rootName);
  const stagingData = path.join(stagingRoot, 'data');
  const stagingProfiles = path.join(stagingData, 'profiles');
  const stagingMedia = path.join(stagingData, 'media');
  const stagingMigration = path.join(stagingRoot, 'migration');

  console.log(`[export] Bat dau dong goi tool & du lieu ra: ${zipPath}`);

  try {
    fs.mkdirSync(stagingProfiles, { recursive: true });
    fs.mkdirSync(stagingMigration, { recursive: true });

    // 1. Snapshot SQLite an toan (gop WAL)
    const snapshotDbPath = path.join(stagingData, 'app.db');
    const srcDb = new DatabaseSync(db.DB_PATH, { readOnly: true });
    try {
      srcDb.exec('PRAGMA busy_timeout = 5000;');
      const escaped = snapshotDbPath.replace(/'/g, "''");
      srcDb.exec(`VACUUM INTO '${escaped}';`);
    } finally {
      srcDb.close();
    }
    console.log('[export] Da snapshot SQLite (gop WAL) thanh cong.');

    // 2. Doc danh sach tai khoan & thong ke tu snapshot DB
    const snapDb = new DatabaseSync(snapshotDbPath, { readOnly: true });
    let accounts = [];
    let stats = {};
    try {
      accounts = snapDb.prepare('SELECT * FROM accounts ORDER BY id ASC').all();
      stats = {
        accounts: accounts.length,
        sources: snapDb.prepare('SELECT COUNT(*) AS c FROM sources').get().c,
        destinations: snapDb.prepare('SELECT COUNT(*) AS c FROM destinations').get().c,
        posts: snapDb.prepare('SELECT COUNT(*) AS c FROM posts').get().c,
        saved_posts: snapDb.prepare('SELECT COUNT(*) AS c FROM posts WHERE is_saved = 1').get().c,
        post_jobs: snapDb.prepare('SELECT COUNT(*) AS c FROM post_jobs').get().c,
        settings: snapDb.prepare('SELECT COUNT(*) AS c FROM settings').get().c,
      };
    } finally {
      snapDb.close();
    }

    // 3. Xuat cookie Facebook da giai ma cho tung tai khoan
    const cookiesBackup = [];
    const accountSummaries = [];
    for (const acc of accounts) {
      const profileFolder = db.portableBasename(acc.profile_dir);
      const cookies = await extractCookiesForProfile(acc.profile_dir);
      const hasSession = hasSessionCookies(cookies);
      console.log(
        `[export] Account #${acc.id} (${acc.name}): exported ${cookies.length} cookies (has_session=${hasSession})`
      );
      cookiesBackup.push({
        account_id: acc.id,
        name: acc.name,
        profile_folder: profileFolder,
        status: acc.status,
        cookie_count: cookies.length,
        has_session: hasSession,
        cookies,
      });
      accountSummaries.push({
        id: acc.id,
        name: acc.name,
        profile_folder: profileFolder,
        cookie_count: cookies.length,
        has_session: hasSession,
      });
    }

    fs.writeFileSync(
      path.join(stagingMigration, 'cookies_backup.json'),
      JSON.stringify(cookiesBackup, null, 2),
      'utf8'
    );

    // 4. Sao chep ma nguon, node_modules, va data/media
    const copyDirs = ['src', 'public', 'tests', 'node_modules'];
    for (const d of copyDirs) {
      const src = path.join(ROOT_DIR, d);
      if (fs.existsSync(src)) {
        fs.cpSync(src, path.join(stagingRoot, d), { recursive: true });
      }
    }
    if (fs.existsSync(db.MEDIA_DIR)) {
      fs.cpSync(db.MEDIA_DIR, stagingMedia, { recursive: true });
    } else {
      fs.mkdirSync(stagingMedia, { recursive: true });
    }

    const rootFiles = [
      'package.json',
      'package-lock.json',
      'Mo_Tool.vbs',
      'tray.ps1',
      'start.bat',
      'Tat_Tool.bat',
      'README.md',
      'Cai_Dat_May_Moi.bat',
      'HUONG_DAN_CHUYEN_MAY.txt',
      'HUONG_DAN_SU_DUNG.txt',
      'Cai_Dat_Mac.command',
      'Mo_Tool_Mac.command',
      'Tat_Tool_Mac.command',
      'HUONG_DAN_MAC.txt',
    ];
    for (const f of rootFiles) {
      const src = path.join(ROOT_DIR, f);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(stagingRoot, f));
      }
    }

    // 5. Sao chep chi 4 profile dang hoat dong (bo cache & cookie DPAPI may cu)
    for (const acc of accounts) {
      const profileFolder = db.portableBasename(acc.profile_dir);
      if (!profileFolder) continue;
      const srcProfile = acc.profile_dir;
      const dstProfile = path.join(stagingProfiles, profileFolder);
      copyProfileSanitized(srcProfile, dstProfile);
    }
    console.log('[export] Da sao chep ma nguon, media va cac profile sach.');

    // 6. Ghi manifest.json
    const mediaFilesCount = countFilesRecursive(stagingMedia);
    const manifest = {
      exported_at: new Date().toISOString(),
      node_version: process.version,
      stats: {
        ...stats,
        media_files: mediaFilesCount,
      },
      accounts: accountSummaries,
    };
    fs.writeFileSync(
      path.join(stagingMigration, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );

    // 7. Nen thanh file .zip
    if (fs.existsSync(zipPath)) {
      fs.rmSync(zipPath, { force: true });
    }
    const zipParent = path.dirname(zipPath);
    if (!fs.existsSync(zipParent)) {
      fs.mkdirSync(zipParent, { recursive: true });
    }
    const pyZipScript = [
      'import os, sys, zipfile',
      'src_root = os.path.abspath(sys.argv[1])',
      'zip_path = os.path.abspath(sys.argv[2])',
      'media_exts = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".mp4"}',
      'with zipfile.ZipFile(zip_path, "w") as zf:',
      '    for dirpath, dirnames, filenames in os.walk(src_root):',
      '        rel_dir = os.path.relpath(dirpath, src_root).replace("\\\\", "/")',
      '        for fn in filenames:',
      '            full = os.path.join(dirpath, fn)',
      '            arc = fn if rel_dir == "." else f"{rel_dir}/{fn}"',
      '            ext = os.path.splitext(fn)[1].lower()',
      '            is_exec = ext in {".command", ".sh"} or ("/node_modules/.bin/" in f"/{arc}" and ext not in {".cmd", ".ps1"})',
      '            zi = zipfile.ZipInfo(arc)',
      '            zi.create_system = 3',
      '            zi.external_attr = (0o100755 if is_exec else 0o100644) << 16',
      '            zi.compress_type = zipfile.ZIP_STORED if ext in media_exts else zipfile.ZIP_DEFLATED',
      '            with open(full, "rb") as f:',
      '                data = f.read()',
      '            if is_exec:',
      '                data = data.replace(b"\\r\\n", b"\\n")',
      '            zf.writestr(zi, data)',
    ].join('\n');
    execFileSync('python', ['-c', pyZipScript, parentStaging, zipPath], {
      stdio: 'inherit',
    });

    if (!fs.existsSync(zipPath) || fs.statSync(zipPath).size === 0) {
      throw new Error('Tao file ZIP that bai (file rong hoac khong ton tai).');
    }

    const sizeMb = (fs.statSync(zipPath).size / (1024 * 1024)).toFixed(2);
    console.log(`[export] HOAN TAT! File ZIP: ${zipPath} (${sizeMb} MB)`);
  } finally {
    if (fs.existsSync(parentStaging)) {
      fs.rmSync(parentStaging, { recursive: true, force: true });
    }
  }
}

async function runRestore() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    console.error(
      `[restore] Node.js hien tai (${process.version}) qua cu. Can Node.js >= 22.13.0 (khuyen nghi Node 24 LTS).`
    );
    process.exit(1);
  }

  db.initDb();
  const norm = db.normalizePortablePaths();
  console.log(
    `[restore] Da chuan hoa duong dan: ${norm.updatedAccounts} tai khoan, ${norm.updatedPosts} bai viet.`
  );

  const mediaCount = countFilesRecursive(db.MEDIA_DIR);
  console.log(`[restore] So file anh trong data/media: ${mediaCount}`);

  const cookiesBackupPath = path.join(MIGRATION_DIR, 'cookies_backup.json');
  const restoreResults = [];

  if (fs.existsSync(cookiesBackupPath)) {
    const entries = JSON.parse(fs.readFileSync(cookiesBackupPath, 'utf8'));
    const allAccounts = db.listAccounts();

    for (const entry of entries) {
      if (!entry.cookies || entry.cookies.length === 0) {
        console.log(
          `[restore] Account #${entry.account_id} (${entry.name}): khong co cookie backup, bo qua.`
        );
        restoreResults.push({
          account_id: entry.account_id,
          name: entry.name,
          status: 'skipped_no_cookies',
        });
        continue;
      }

      const acc =
        allAccounts.find((a) => a.id === entry.account_id) ||
        allAccounts.find(
          (a) => db.portableBasename(a.profile_dir) === entry.profile_folder
        );
      if (!acc) {
        console.log(
          `[restore] Khong tim thay tai khoan #${entry.account_id} (${entry.name}) trong DB.`
        );
        continue;
      }

      let res = await browserManager
        .importCookiesToAccount(acc, entry.cookies, {
          facebookOnly: true,
          closeAfter: true,
          headless: true,
        })
        .catch((err) => ({ status: 'error', error: err.message }));

      if (res.status !== 'logged_in') {
        res = await browserManager
          .importCookiesToAccount(acc, entry.cookies, {
            facebookOnly: true,
            closeAfter: true,
            headless: false,
          })
          .catch((err) => ({ status: 'error', error: err.message }));
      }

      console.log(
        `[restore] Account #${acc.id} (${acc.name}): trang thai = ${res.status}`
      );
      restoreResults.push({
        account_id: acc.id,
        name: acc.name,
        status: res.status,
      });
    }
  } else {
    console.log('[restore] Khong tim thay migration/cookies_backup.json, bo qua nhap cookie.');
  }

  fs.mkdirSync(MIGRATION_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(MIGRATION_DIR, 'restore_done.json'),
    JSON.stringify(
      {
        restored_at: new Date().toISOString(),
        normalized: norm,
        media_files: mediaCount,
        accounts: restoreResults,
      },
      null,
      2
    ),
    'utf8'
  );
  console.log('[restore] HOAN TAT KHOI PHUC!');
}

async function main() {
  const { cmd, zipPath, rootName } = parseArgs(process.argv);
  if (cmd === 'export') {
    await runExport(zipPath, rootName);
  } else if (cmd === 'restore') {
    await runRestore();
  } else {
    console.log('Su dung:');
    console.log('  node src/migrate.js export [--zip <duong_dan_zip>]');
    console.log('  node src/migrate.js restore');
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[migrate error]', err.message);
    process.exit(1);
  });
}
