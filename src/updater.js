const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const db = require('./db');

const ROOT_DIR = db.ROOT_DIR;

function getVersionFilePath() {
  return path.join(db.DATA_DIR, 'version.json');
}

function getLocalVersion() {
  const versionPath = getVersionFilePath();
  if (fs.existsSync(versionPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
      if (parsed && parsed.sha) {
        return {
          sha: String(parsed.sha),
          shortSha: String(parsed.shortSha || parsed.sha.slice(0, 7)),
          message: String(parsed.message || ''),
          date: String(parsed.date || ''),
          updatedAt: String(parsed.updatedAt || ''),
        };
      }
    } catch {
      // fallback to git
    }
  }

  if (fs.existsSync(path.join(ROOT_DIR, '.git'))) {
    try {
      const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const info = execFileSync('git', ['log', '-1', '--format=%cI|||%s'], {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      const [date = '', ...msgParts] = info.split('|||');
      return {
        sha,
        shortSha: sha.slice(0, 7),
        message: msgParts.join('|||'),
        date,
        updatedAt: '',
      };
    } catch {
      // ignore if git not installed
    }
  }

  return {
    sha: '',
    shortSha: 'unknown',
    message: '',
    date: '',
    updatedAt: '',
  };
}

function getUpdateConfig() {
  const settings = db.getAllSettings();
  const repo = String(settings.update_repo || 'pongpz/fb-repost-studio').trim();
  const branch = String(settings.update_branch || 'main').trim();
  const token = String(settings.update_github_token || '').trim();
  return { repo, branch, token };
}

function buildGithubHeaders(token) {
  const headers = {
    'User-Agent': 'FB-Repost-Studio-Updater',
    Accept: 'application/vnd.github+json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function checkForUpdate() {
  const { repo, branch, token } = getUpdateConfig();
  const local = getLocalVersion();
  const url = `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`;
  const res = await fetch(url, { headers: buildGithubHeaders(token) });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(
      `Không kiểm tra được cập nhật từ GitHub (${res.status}): ${errText.slice(0, 160)}`
    );
  }
  const data = await res.json();
  const remoteSha = String(data.sha || '');
  const remote = {
    sha: remoteSha,
    shortSha: remoteSha.slice(0, 7),
    message: String(data.commit?.message || '').split('\n')[0],
    date: String(data.commit?.committer?.date || data.commit?.author?.date || ''),
    author: String(data.commit?.author?.name || ''),
    htmlUrl: String(data.html_url || ''),
  };
  const hasUpdate = Boolean(remoteSha && local.sha !== remoteSha);
  return {
    ok: true,
    hasUpdate,
    repo,
    branch,
    local,
    remote,
  };
}

function collectJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(full, out);
    } else if (entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

async function applyUpdate() {
  const check = await checkForUpdate();
  const { repo, branch, token } = getUpdateConfig();

  const stamp = Date.now();
  const tmpDir = path.join(os.tmpdir(), `fb_repost_update_${stamp}`);
  const tarPath = path.join(tmpDir, 'update.tar.gz');
  const extractDir = path.join(tmpDir, 'extracted');

  try {
    fs.mkdirSync(extractDir, { recursive: true });
    const tarballUrl = `https://api.github.com/repos/${repo}/tarball/${encodeURIComponent(branch)}`;
    const res = await fetch(tarballUrl, {
      headers: buildGithubHeaders(token),
      redirect: 'follow',
    });
    if (!res.ok) {
      throw new Error(`Không tải được gói cập nhật từ GitHub (${res.status}).`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(tarPath, buf);

    execFileSync('tar', ['-xzf', tarPath, '-C', extractDir], {
      stdio: 'ignore',
    });

    const entries = fs.readdirSync(extractDir, { withFileTypes: true });
    const rootEntry = entries.find((e) => e.isDirectory());
    if (!rootEntry) {
      throw new Error('Gói cập nhật tải về không hợp lệ (thiếu thư mục gốc).');
    }
    const srcUpdateDir = path.join(extractDir, rootEntry.name);

    for (const reqFile of ['package.json', 'src/server.js', 'public/app.js']) {
      if (!fs.existsSync(path.join(srcUpdateDir, reqFile))) {
        throw new Error(`Gói cập nhật thiếu file bắt buộc: ${reqFile}`);
      }
    }

    // Syntax-check JS files before overwriting
    const jsToCheck = [
      ...collectJsFiles(path.join(srcUpdateDir, 'src')),
      path.join(srcUpdateDir, 'public', 'app.js'),
    ];
    for (const jsf of jsToCheck) {
      execFileSync(process.execPath, ['--check', jsf], { stdio: 'pipe' });
    }

    // Backup current code
    const backupDir = path.join(db.DATA_DIR, `update_backup_${stamp}`);
    fs.mkdirSync(backupDir, { recursive: true });
    for (const d of ['src', 'public']) {
      const curDir = path.join(ROOT_DIR, d);
      if (fs.existsSync(curDir)) {
        fs.cpSync(curDir, path.join(backupDir, d), { recursive: true });
      }
    }
    if (fs.existsSync(path.join(ROOT_DIR, 'package.json'))) {
      fs.copyFileSync(
        path.join(ROOT_DIR, 'package.json'),
        path.join(backupDir, 'package.json')
      );
    }

    const oldPkgDeps = JSON.stringify(
      JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'))
        .dependencies || {}
    );
    const newPkgDeps = JSON.stringify(
      JSON.parse(fs.readFileSync(path.join(srcUpdateDir, 'package.json'), 'utf8'))
        .dependencies || {}
    );

    // Copy whitelisted source directories & root files (never touch data/, migration/, node_modules/)
    for (const d of ['src', 'public', 'tests']) {
      const s = path.join(srcUpdateDir, d);
      if (fs.existsSync(s)) {
        fs.cpSync(s, path.join(ROOT_DIR, d), { recursive: true });
      }
    }

    const rootWhitelist = [
      'package.json',
      'package-lock.json',
      'Mo_Tool.vbs',
      'tray.ps1',
      'start.bat',
      'Tat_Tool.bat',
      'Cai_Dat_May_Moi.bat',
      'Cai_Dat_Mac.command',
      'Mo_Tool_Mac.command',
      'Tat_Tool_Mac.command',
      'HUONG_DAN_CHUYEN_MAY.txt',
      'HUONG_DAN_MAC.txt',
      'HUONG_DAN_SU_DUNG.txt',
      'README.md',
      '.gitignore',
    ];
    for (const f of rootWhitelist) {
      const s = path.join(srcUpdateDir, f);
      if (fs.existsSync(s)) {
        const dest = path.join(ROOT_DIR, f);
        if (process.platform !== 'win32' && f.endsWith('.command')) {
          const content = fs.readFileSync(s, 'utf8').replace(/\r\n/g, '\n');
          fs.writeFileSync(dest, content, 'utf8');
          fs.chmodSync(dest, 0o755);
        } else {
          fs.copyFileSync(s, dest);
        }
      }
    }

    let npmInstalled = false;
    if (oldPkgDeps !== newPkgDeps) {
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      execFileSync(npmCmd, ['install', '--omit=dev'], {
        cwd: ROOT_DIR,
        stdio: 'ignore',
      });
      npmInstalled = true;
    }

    const versionPayload = {
      sha: check.remote.sha,
      shortSha: check.remote.shortSha,
      message: check.remote.message,
      date: check.remote.date,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(
      getVersionFilePath(),
      JSON.stringify(versionPayload, null, 2),
      'utf8'
    );

    db.addLog(
      'info',
      'updater',
      `Đã cập nhật tool lên phiên bản ${check.remote.shortSha} (${check.remote.message}).`
    );

    return {
      ok: true,
      updated: true,
      remote: check.remote,
      npmInstalled,
      backupDir,
    };
  } finally {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

function scheduleSelfRestart() {
  setTimeout(() => {
    try {
      if (process.platform === 'win32') {
        const psCmd = `Start-Sleep -Seconds 1; Start-Process -FilePath 'node' -ArgumentList 'src/server.js' -WorkingDirectory '${ROOT_DIR.replace(/'/g, "''")}' -WindowStyle Hidden`;
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        child.unref();
      } else {
        const shCmd = `sleep 1; cd "${ROOT_DIR.replace(/"/g, '\\"')}" && nohup node src/server.js > data/server.log 2>&1 & echo $! > data/server.pid`;
        const child = spawn('/bin/sh', ['-c', shCmd], {
          detached: true,
          stdio: 'ignore',
        });
        child.unref();
      }
    } catch {
      // ignore
    }
    process.exit(0);
  }, 700);
}

module.exports = {
  getVersionFilePath,
  getLocalVersion,
  checkForUpdate,
  applyUpdate,
  scheduleSelfRestart,
};
