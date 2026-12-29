const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const db = require('./db');

const activeContexts = new Map();
const accountLocks = new Map();

async function withAccountLock(accountId, fn) {
  const prev = accountLocks.get(accountId) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  accountLocks.set(accountId, prev.then(() => next));

  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function launchContextForAccount(account, { headless = false } = {}) {
  const wantHeadless = Boolean(headless);
  if (activeContexts.has(account.id)) {
    const existing = activeContexts.get(account.id);
    if (existing.headless === wantHeadless) {
      try {
        existing.context.pages();
        return existing.context;
      } catch {
        activeContexts.delete(account.id);
      }
    } else {
      await closeAccountBrowser(account.id);
    }
  }

  if (!fs.existsSync(account.profile_dir)) {
    fs.mkdirSync(account.profile_dir, { recursive: true });
  }

  const args = [
    '--disable-blink-features=AutomationControlled',
    '--no-default-browser-check',
  ];
  if (!wantHeadless) {
    const offsetIdx = Math.max(0, (Number(account.id) || 1) - 1) % 4;
    args.push(
      '--window-size=1280,860',
      `--window-position=${40 + offsetIdx * 110},${30 + offsetIdx * 40}`
    );
  }

  const launchOpts = {
    headless: wantHeadless,
    viewport: { width: 1280, height: 860 },
    locale: 'vi-VN',
    timezoneId: 'Asia/Ho_Chi_Minh',
    args,
  };

  let context;
  try {
    context = await chromium.launchPersistentContext(account.profile_dir, {
      ...launchOpts,
      channel: 'chrome',
    });
  } catch (chromeErr) {
    if (/Opening in existing browser session|already in use|ProcessSingleton/i.test(chromeErr.message || '')) {
      throw new Error(
        `Cửa sổ Chrome của tài khoản "${account.name}" đang mở sẵn bên ngoài. Hãy đóng cửa sổ Chrome đó rồi thử lại!`
      );
    }
    db.addLog(
      'warn',
      'browser',
      `Không mở được Chrome hệ thống (${chromeErr.message}), chuyển sang Chromium tích hợp.`
    );
    context = await chromium.launchPersistentContext(
      account.profile_dir,
      launchOpts
    );
  }

  context.on('close', () => {
    activeContexts.delete(account.id);
  });

  activeContexts.set(account.id, { context, headless: wantHeadless });
  return context;
}

async function getOrCreatePage(context) {
  const pages = context.pages();
  if (pages.length > 0) {
    return pages[0];
  }
  return await context.newPage();
}

async function closeAccountBrowser(accountId) {
  const entry = activeContexts.get(accountId);
  if (entry) {
    activeContexts.delete(accountId);
    try {
      await entry.context.close();
    } catch {
      // ignore close errors
    }
  }
}

async function bringPageToFront(page) {
  try {
    await page.bringToFront();
  } catch {
    // ignore
  }
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: { windowState: 'normal' },
    });
    await cdp.detach().catch(() => {});
  } catch {
    // ignore if CDP window bounds not supported
  }
}

async function detectAuthState(page) {
  const url = page.url().toLowerCase();

  if (
    url.includes('/checkpoint') ||
    url.includes('two_step_verification') ||
    url.includes('/recover/')
  ) {
    return 'checkpoint';
  }

  if (url.includes('/login')) {
    return 'not_logged_in';
  }

  const state = await page.evaluate(() => {
    const hasLoginEmail = Boolean(document.querySelector('input[name="email"]'));
    const hasLoginPass = Boolean(document.querySelector('input[name="pass"]'));
    if (hasLoginEmail && hasLoginPass) {
      return 'not_logged_in';
    }

    const bodyText = (document.body?.innerText || '').toLowerCase();
    if (
      bodyText.includes('kiểm tra bảo mật') ||
      bodyText.includes('xác nhận danh tính') ||
      bodyText.includes('tài khoản của bạn đã bị khóa') ||
      bodyText.includes('confirm your identity') ||
      bodyText.includes('we suspended your account')
    ) {
      return 'checkpoint';
    }

    const hasNav = Boolean(
      document.querySelector(
        '[role="navigation"], [aria-label="Facebook"], [aria-label="Trang chủ"], [aria-label="Home"]'
      )
    );
    if (hasNav) {
      return 'logged_in';
    }
    return 'logged_in';
  });

  return state;
}

async function openLoginWindow(account) {
  const context = await launchContextForAccount(account, { headless: false });
  const page = await getOrCreatePage(context);
  await bringPageToFront(page);
  await page.goto('https://www.facebook.com/', {
    waitUntil: 'domcontentloaded',
    timeout: 45000,
  });
  db.addLog(
    'info',
    'account',
    `Đã mở Chrome cho tài khoản "${account.name}". Hãy đăng nhập thủ công trên cửa sổ Chrome rồi bấm "Kiểm tra đăng nhập".`
  );
  return { opened: true };
}

async function checkAccountSession(account) {
  return await withAccountLock(account.id, async () => {
    let status = 'not_logged_in';
    try {
      const settings = db.getAllSettings();
      const headless = settings.headless === '1';
      const context = await launchContextForAccount(account, { headless });
      const page = await getOrCreatePage(context);

      await page.goto('https://www.facebook.com/', {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      await page.waitForTimeout(2500);

      status = await detectAuthState(page);
      const updated = db.updateAccount(account.id, {
        status,
        last_checked_at: new Date().toISOString(),
      });

      db.addLog(
        status === 'logged_in' ? 'info' : 'warn',
        'account',
        `Kiểm tra "${account.name}": trạng thái = ${status}`
      );
      return updated;
    } finally {
      if (status === 'logged_in') {
        await closeAccountBrowser(account.id);
      }
    }
  });
}

function parseAndNormalizeCookies(rawInput, { facebookOnly = true } = {}) {
  let rawList = [];

  if (Array.isArray(rawInput)) {
    rawList = rawInput;
  } else if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) return [];
    let parsedJson = null;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch {
      parsedJson = null;
    }

    if (Array.isArray(parsedJson)) {
      rawList = parsedJson;
    } else if (parsedJson && Array.isArray(parsedJson.cookies)) {
      rawList = parsedJson.cookies;
    } else {
      // Parse semicolon-separated header string: c_user=...; xs=...
      rawList = trimmed
        .split(';')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const eqIdx = part.indexOf('=');
          if (eqIdx <= 0) return null;
          return {
            name: part.slice(0, eqIdx).trim(),
            value: part.slice(eqIdx + 1).trim(),
            domain: '.facebook.com',
            path: '/',
            secure: true,
          };
        })
        .filter(Boolean);
    }
  } else {
    return [];
  }

  const normalized = [];
  for (const c of rawList) {
    if (!c || !c.name) continue;
    const name = String(c.name).trim();
    if (!name) continue;

    let domain = String(c.domain || '.facebook.com').trim();
    const lowerDomain = domain.toLowerCase();
    if (
      facebookOnly &&
      !lowerDomain.includes('facebook.com') &&
      !lowerDomain.includes('fb.com') &&
      !lowerDomain.includes('messenger.com')
    ) {
      continue;
    }

    let path = c.path ? String(c.path) : '/';
    let secure = Boolean(c.secure);

    if (name.startsWith('__Host-')) {
      secure = true;
      path = '/';
      domain = domain.replace(/^\.+/, '');
    }

    const cookieObj = {
      name,
      value: String(c.value ?? ''),
      domain,
      path,
      httpOnly: Boolean(c.httpOnly),
      secure,
    };

    const rawSameSite = String(c.sameSite || '').toLowerCase();
    if (rawSameSite === 'no_restriction' || rawSameSite === 'none') {
      cookieObj.sameSite = 'None';
      cookieObj.secure = true;
    } else if (rawSameSite === 'lax') {
      cookieObj.sameSite = 'Lax';
    } else if (rawSameSite === 'strict') {
      cookieObj.sameSite = 'Strict';
    }

    const expVal = c.expirationDate ?? c.expires;
    if (!c.session && expVal !== undefined && expVal !== null) {
      const num = Number(expVal);
      if (Number.isFinite(num) && num > 0) {
        cookieObj.expires = Math.floor(num);
      }
    }

    normalized.push(cookieObj);
  }

  return normalized;
}

async function importCookiesToAccount(
  account,
  rawInput,
  { facebookOnly = true, closeAfter = false, headless = null } = {}
) {
  const normalized = parseAndNormalizeCookies(rawInput, { facebookOnly });
  if (normalized.length === 0) {
    throw new Error(
      'Không tìm thấy cookie hợp lệ nào (hãy kiểm tra định dạng JSON hoặc chuỗi cookie Facebook).'
    );
  }

  return await withAccountLock(account.id, async () => {
    const useHeadless =
      headless !== null
        ? Boolean(headless)
        : db.getAllSettings().headless === '1';

    const context = await launchContextForAccount(account, {
      headless: useHeadless,
    });

    let importedCount = 0;
    try {
      await context.addCookies(normalized);
      importedCount = normalized.length;
    } catch {
      for (const c of normalized) {
        try {
          await context.addCookies([c]);
          importedCount++;
        } catch {
          // skip individual invalid cookie
        }
      }
    }

    const page = await getOrCreatePage(context);
    await page.goto('https://www.facebook.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await page.waitForTimeout(3000);

    const status = await detectAuthState(page);
    const updated = db.updateAccount(account.id, {
      status,
      last_checked_at: new Date().toISOString(),
    });

    db.addLog(
      status === 'logged_in' ? 'info' : 'warn',
      'account',
      `Đã nhập ${importedCount}/${normalized.length} cookie vào "${account.name}". Trạng thái: ${status}`
    );

    if (closeAfter) {
      await closeAccountBrowser(account.id);
    }

    return {
      importedCount,
      totalParsed: normalized.length,
      status,
      account: updated,
    };
  });
}

function formatMemberCount(count) {
  const num = Number(count);
  if (!Number.isFinite(num) || num <= 0) return '';
  return `${Math.round(num).toLocaleString('vi-VN')} thành viên`;
}

function parseMemberCountText(raw) {
  const str = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!str) return { count: null, text: '' };

  const m = str.match(
    /(\d+(?:[.,]\d+)?)\s*(k|m|nghìn|nghin|ngàn|ngan|triệu|trieu)?\s*(?:thành viên|thanh vien|members?)/i
  );
  if (!m) return { count: null, text: '' };

  let numStr = m[1];
  const unit = (m[2] || '').toLowerCase();
  let mult = 1;
  if (unit === 'k' || unit === 'nghìn' || unit === 'nghin' || unit === 'ngàn' || unit === 'ngan') {
    mult = 1000;
  } else if (unit === 'm' || unit === 'triệu' || unit === 'trieu') {
    mult = 1000000;
  }

  let val;
  if (mult > 1) {
    val = parseFloat(numStr.replace(',', '.')) * mult;
  } else if (/^\d{1,3}(?:[.,]\d{3})+$/.test(numStr)) {
    val = parseInt(numStr.replace(/[.,]/g, ''), 10);
  } else {
    val = parseFloat(numStr.replace(',', '.'));
  }

  if (!Number.isFinite(val) || val <= 0) {
    return { count: null, text: '' };
  }
  const rounded = Math.round(val);
  return { count: rounded, text: formatMemberCount(rounded) };
}

function normalizeGroupUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const m = s.match(/facebook\.com\/groups\/([^/?#]+)/i);
  if (!m) return '';
  const slug = m[1];
  if (
    /^(feed|discover|joins|create|notifications|search|category)$/i.test(slug)
  ) {
    return '';
  }
  return `https://www.facebook.com/groups/${slug}/`;
}

async function fetchShareableGroups(
  account,
  { mode = 'scan', closeAfter = true } = {}
) {
  if (mode === 'favorites') {
    const settings = db.getAllSettings();
    const favoriteGroups = db
      .safeJsonParse(settings.favorite_groups_json || '[]', [])
      .filter((g) => g && g.name);
    if (favoriteGroups.length > 0) {
      db.addLog(
        'info',
        'account',
        `Đã tải ${favoriteGroups.length} nhóm quen thuộc đã cấu hình.`
      );
      return {
        groups: favoriteGroups.map((g) => g.name),
        groupItems: favoriteGroups.map((g) => ({
          name: g.name,
          url: g.url || '',
          member_count: null,
          member_count_text: '',
        })),
        favoriteGroups,
        source: 'favorites',
      };
    }
  }

  return await withAccountLock(account.id, async () => {
    const settings = db.getAllSettings();
    const headless = settings.headless === '1';
    const context = await launchContextForAccount(account, { headless });
    const page = await getOrCreatePage(context);

    const gqlMap = new Map();
    const collectFromObj = (obj, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 10) return;
      if (Array.isArray(obj)) {
        for (const item of obj) collectFromObj(item, depth + 1);
        return;
      }
      const rawUrl = obj.url || obj.uri || obj.group_url || '';
      const normUrl = normalizeGroupUrl(rawUrl);
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (normUrl && name) {
        const rawCount =
          obj.member_count ??
          obj.group_member_profiles?.count ??
          obj.members_count ??
          null;
        let count = Number.isFinite(Number(rawCount)) && Number(rawCount) > 0 ? Math.round(Number(rawCount)) : null;
        let text = count ? formatMemberCount(count) : '';
        if (!count && typeof obj.formatted_member_count === 'string') {
          const p = parseMemberCountText(obj.formatted_member_count);
          count = p.count;
          text = p.text;
        }
        const prev = gqlMap.get(normUrl);
        if (!prev || (count && !prev.member_count)) {
          gqlMap.set(normUrl, {
            name,
            url: normUrl,
            member_count: count || prev?.member_count || null,
            member_count_text: text || prev?.member_count_text || '',
          });
        }
      }
      for (const v of Object.values(obj)) {
        if (v && typeof v === 'object') collectFromObj(v, depth + 1);
      }
    };

    const onResponse = async (res) => {
      try {
        if (!res.url().includes('/api/graphql/')) return;
        const txt = await res.text();
        for (const line of txt.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try {
            collectFromObj(JSON.parse(line));
          } catch {
            // ignore non-json line
          }
        }
      } catch {
        // ignore response read errors
      }
    };

    page.on('response', onResponse);

    try {
      await page.goto('https://www.facebook.com/groups/joins/?nav_source=tab', {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      await page.waitForTimeout(3000);

      const authState = await detectAuthState(page);
      if (authState !== 'logged_in') {
        db.updateAccount(account.id, {
          status: authState,
          last_checked_at: new Date().toISOString(),
        });
        throw new Error(
          `Tài khoản "${account.name}" chưa sẵn sàng (${authState}). Hãy đăng nhập lại trước.`
        );
      }

      // Parse SSR JSON scripts if present
      const ssrTexts = await page
        .evaluate(() =>
          Array.from(document.querySelectorAll('script[type="application/json"]'))
            .map((s) => s.textContent || '')
            .filter((t) => t.includes('/groups/'))
        )
        .catch(() => []);
      for (const t of ssrTexts) {
        try {
          collectFromObj(JSON.parse(t));
        } catch {
          // ignore
        }
      }

      // Scroll to load all joined groups
      let lastCount = 0;
      let stableSteps = 0;
      for (let step = 0; step < 45; step++) {
        const curCount = await page
          .evaluate(() => {
            const root = document.querySelector('[role="main"]') || document.body;
            const links = Array.from(root.querySelectorAll('a[href*="/groups/"]'));
            const set = new Set();
            for (const a of links) {
              const m = (a.href || '').match(/facebook\.com\/groups\/([^/?#]+)/i);
              if (m && !/^(feed|discover|joins|create|notifications|search|category)$/i.test(m[1])) {
                set.add(m[1]);
              }
            }
            return set.size;
          })
          .catch(() => 0);

        if (curCount > lastCount) {
          lastCount = curCount;
          stableSteps = 0;
        } else {
          stableSteps++;
          if (stableSteps >= 4 && step >= 3) break;
        }

        await page
          .evaluate(() => window.scrollBy(0, Math.floor(window.innerHeight * 0.85)))
          .catch(() => {});
        await page.waitForTimeout(900 + Math.floor(Math.random() * 400));
      }

      // Extract groups from DOM
      const domGroups = await page.evaluate(() => {
        const root = document.querySelector('[role="main"]') || document.body;
        const anchors = Array.from(root.querySelectorAll('a[href*="/groups/"]'));
        const byUrl = new Map();
        const noiseSet = new Set([
          'xem nhóm',
          'view group',
          'truy cập',
          'visit',
          'tham gia',
          'join',
          'đã tham gia',
          'joined',
        ]);

        for (const a of anchors) {
          const href = a.href || '';
          const m = href.match(/facebook\.com\/groups\/([^/?#]+)/i);
          if (!m) continue;
          const slug = m[1];
          if (/^(feed|discover|joins|create|notifications|search|category)$/i.test(slug)) {
            continue;
          }
          const normUrl = `https://www.facebook.com/groups/${slug}/`;
          const rawText = (a.innerText || a.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!rawText || noiseSet.has(rawText.toLowerCase())) continue;

          // Find nearest card container text to look for member count
          let card = a.parentElement;
          for (let i = 0; i < 5 && card; i++) {
            const ct = (card.innerText || '').trim();
            if (/thành viên|thanh vien|members?/i.test(ct)) break;
            card = card.parentElement;
          }
          const cardText = card ? (card.innerText || '').replace(/\s+/g, ' ').trim() : '';
          const prev = byUrl.get(normUrl);
          if (!prev || rawText.length > prev.name.length) {
            byUrl.set(normUrl, {
              name: rawText,
              url: normUrl,
              cardText,
            });
          }
        }
        return Array.from(byUrl.values());
      });

      const merged = new Map();
      for (const g of gqlMap.values()) {
        merged.set(g.url, { ...g });
      }
      for (const dg of domGroups) {
        const parsed = parseMemberCountText(dg.cardText);
        const prev = merged.get(dg.url);
        merged.set(dg.url, {
          name: dg.name || prev?.name || dg.url,
          url: dg.url,
          member_count: prev?.member_count || parsed.count || null,
          member_count_text: prev?.member_count_text || parsed.text || '',
        });
      }

      // Visit group pages in a small 3-tab pool for groups still missing member_count
      const missingUrls = Array.from(merged.values())
        .filter((g) => !g.member_count && g.url)
        .map((g) => g.url);

      if (missingUrls.length > 0) {
        const poolSize = Math.min(3, missingUrls.length);
        const workers = [page];
        for (let w = 1; w < poolSize; w++) {
          workers.push(await context.newPage());
        }
        let cursor = 0;
        const runWorker = async (workerPage) => {
          while (cursor < missingUrls.length) {
            const u = missingUrls[cursor++];
            try {
              await workerPage.goto(u, {
                waitUntil: 'domcontentloaded',
                timeout: 15000,
              });
              let rawMatch = '';
              for (let t = 0; t < 5; t++) {
                rawMatch = await workerPage
                  .evaluate(() => {
                    const m = (document.body.innerText || '').match(
                      /(\d+(?:[.,]\d+)?\s*(?:[KMkm]|nghìn|nghin|ngàn|triệu|trieu)?\s*(?:thành viên|thanh vien|members?))/i
                    );
                    return m ? m[1] : '';
                  })
                  .catch(() => '');
                if (rawMatch) break;
                await workerPage.waitForTimeout(400);
              }
              if (rawMatch) {
                const item = merged.get(u);
                const p = parseMemberCountText(rawMatch);
                if (item && p.count) {
                  item.member_count = p.count;
                  item.member_count_text = p.text;
                }
              }
            } catch {
              // ignore single group timeout
            }
          }
        };
        try {
          await Promise.all(workers.map((wp) => runWorker(wp)));
        } finally {
          for (let w = 1; w < workers.length; w++) {
            await workers[w].close().catch(() => {});
          }
        }
      }

      const groupItems = Array.from(merged.values()).sort((a, b) => {
        const ca = a.member_count || 0;
        const cb = b.member_count || 0;
        if (cb !== ca) return cb - ca;
        return String(a.name).localeCompare(String(b.name), 'vi');
      });

      const scannedAt = new Date().toISOString();
      db.updateAccount(account.id, {
        groups_json: JSON.stringify(groupItems),
        groups_scanned_at: scannedAt,
      });

      db.addLog(
        'info',
        'account',
        `Đã quét ${groupItems.length} nhóm của "${account.name}" (có số thành viên: ${groupItems.filter((g) => g.member_count).length}).`
      );
      return {
        groups: groupItems.map((g) => g.name),
        groupItems,
        total: groupItems.length,
        scannedAt,
        source: 'profile_scan',
      };
    } finally {
      page.off('response', onResponse);
      if (closeAfter) {
        await closeAccountBrowser(account.id);
      }
    }
  });
}

async function resolveGroupUrls(urls) {
  const settings = db.getAllSettings();
  const existing = db.safeJsonParse(settings.favorite_groups_json || '[]', []);
  const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
  const existingMap = new Map(existing.map((g) => [norm(g.url), g]));

  const cleanUrls = (Array.isArray(urls) ? urls : [])
    .map((u) => String(u || '').trim())
    .filter(Boolean);

  const results = [];
  const toFetch = [];
  for (const url of cleanUrls) {
    const hit = existingMap.get(norm(url));
    if (hit && hit.name) {
      results.push({ name: hit.name, url });
    } else {
      toFetch.push(url);
    }
  }

  if (toFetch.length > 0) {
    let browser;
    try {
      browser = await chromium.launch({ headless: true, channel: 'chrome' });
    } catch {
      browser = await chromium.launch({ headless: true });
    }
    try {
      const ctx = await browser.newContext({
        locale: 'vi-VN',
        viewport: { width: 1280, height: 860 },
      });
      const page = await ctx.newPage();
      for (const url of toFetch) {
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
          await page.waitForTimeout(1500);
          const name = await page.evaluate(() => {
            const h1 = document.querySelector('h1')?.innerText?.trim() || '';
            const og =
              document
                .querySelector('meta[property="og:title"]')
                ?.getAttribute('content')
                ?.replace(/\s*\|\s*Facebook\s*$/i, '')
                .trim() || '';
            const title = (document.title || '')
              .replace(/\s*\|\s*Facebook\s*$/i, '')
              .replace(/^\(\d+\)\s*/, '')
              .trim();
            return h1 || og || title;
          });
          results.push({ name: name || url, url });
        } catch {
          results.push({ name: url, url });
        }
      }
    } finally {
      await browser.close();
    }
  }

  return results;
}

function getChromeUserDataDir() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'User Data');
  }
  return path.join(os.homedir(), '.config', 'google-chrome');
}

function copyProfileDirPosix(srcDir, destDir) {
  const skipDirs = new Set([
    'Cache',
    'Code Cache',
    'GPUCache',
    'DawnCache',
    'DawnGraphiteCache',
    'DawnWebGPUCache',
    'GrShaderCache',
    'ShaderCache',
    'Service Worker',
    'Crashpad',
  ]);
  const skipFiles = new Set([
    'SingletonLock',
    'SingletonCookie',
    'SingletonSocket',
    'lockfile',
  ]);
  const walk = (src, dst) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, entry.name);
      const d = path.join(dst, entry.name);
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(s, d);
      } else {
        if (skipFiles.has(entry.name)) continue;
        try {
          fs.copyFileSync(s, d);
        } catch {
          // ignore locked files
        }
      }
    }
  };
  walk(srcDir, destDir);
}

function listLocalChromeProfiles() {
  const userDataDir = getChromeUserDataDir();
  const lsPath = path.join(userDataDir, 'Local State');
  if (!fs.existsSync(lsPath)) return [];
  const ls = JSON.parse(fs.readFileSync(lsPath, 'utf8'));
  const infoCache = ls?.profile?.info_cache || {};
  return Object.entries(infoCache).map(([dir, meta]) => ({
    dir,
    name: meta.name || dir,
    user_name: meta.user_name || '',
    gaia_name: meta.gaia_name || '',
  }));
}

function cloneLocalChromeProfile(profileFolder, customName = '') {
  const folder = String(profileFolder || '').trim();
  if (!folder || folder.includes('..') || folder.includes('/') || folder.includes('\\')) {
    throw new Error('Tên thư mục profile Chrome không hợp lệ.');
  }

  const userDataDir = getChromeUserDataDir();
  const srcDir = path.join(userDataDir, folder);
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Không tìm thấy profile Chrome: ${srcDir}`);
  }

  const safeSlug = folder.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
  const targetDir = path.join(db.PROFILES_DIR, `chrome_${safeSlug}_${Date.now()}`);
  const destDefault = path.join(targetDir, 'Default');
  fs.mkdirSync(destDefault, { recursive: true });

  const localStateSrc = path.join(userDataDir, 'Local State');
  if (fs.existsSync(localStateSrc)) {
    try {
      fs.copyFileSync(localStateSrc, path.join(targetDir, 'Local State'));
    } catch {
      // ignore if locked
    }
  }

  if (process.platform === 'win32') {
    try {
      execFileSync(
        'robocopy',
        [
          srcDir,
          destDefault,
          '/E',
          '/XD',
          'Cache',
          'Code Cache',
          'GPUCache',
          'DawnCache',
          'GrShaderCache',
          'Service Worker',
          'Crashpad',
          '/R:1',
          '/W:1',
          '/NFL',
          '/NDL',
          '/NJH',
          '/NJS',
          '/NC',
          '/NS',
        ],
        { stdio: 'ignore' }
      );
    } catch (err) {
      if (typeof err.status === 'number' && err.status >= 8) {
        throw new Error(`Lỗi sao chép profile Chrome (robocopy exit ${err.status}).`);
      }
    }
  } else {
    copyProfileDirPosix(srcDir, destDefault);
  }

  const profiles = listLocalChromeProfiles();
  const meta = profiles.find((p) => p.dir === folder);
  const displayName =
    String(customName || '').trim() ||
    (meta ? `${meta.name}${meta.gaia_name ? ` (${meta.gaia_name})` : ''}` : folder);

  const created = db.createAccount({
    name: displayName,
    role: 'both',
    profile_dir: targetDir,
  });
  db.addLog('info', 'account', `Đã nhập profile Chrome "${displayName}" từ ${folder}.`);
  return created;
}

module.exports = {
  withAccountLock,
  launchContextForAccount,
  getOrCreatePage,
  closeAccountBrowser,
  detectAuthState,
  openLoginWindow,
  checkAccountSession,
  parseAndNormalizeCookies,
  importCookiesToAccount,
  parseMemberCountText,
  formatMemberCount,
  fetchShareableGroups,
  resolveGroupUrls,
  listLocalChromeProfiles,
  cloneLocalChromeProfile,
  bringPageToFront,
};
