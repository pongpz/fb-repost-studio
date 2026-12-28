const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const human = require('./human');
const browserManager = require('./browserManager');
const rewriter = require('./rewriter');
const imageFilter = require('./imageFilter');
const deduper = require('./deduper');

function formatLocalYmd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseFacebookDate(rawStr, now = new Date()) {
  const s = String(rawStr || '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!s || s.length > 65) return '';

  // Reject real-estate body text (e.g. "10x20m", "32m", "cách biển 5 phút")
  if (/\d+\s*[x×]\s*\d+|m2|m²|thổ cư|ngang|diện tích|giá\s*\d|cách biển/i.test(s)) {
    return '';
  }

  if (
    /^(?:vừa xong|just now|now|\d+\s*(?:giây|phút|giờ|secs?|seconds?|mins?|minutes?|hrs?|hours?|h|m|p|g)(?:\s*(?:trước|ago))?(?:\s*[,·•]\s*.*)?)$/.test(
      s
    ) &&
    !/tháng|ngày|days?|yesterday|hôm qua/.test(s)
  ) {
    return formatLocalYmd(now);
  }

  if (/hôm qua|yesterday/.test(s)) {
    const d = new Date(now);
    d.setDate(d.getDate() - 1);
    return formatLocalYmd(d);
  }

  const daysAgo = s.match(
    /^(\d+)\s*(?:ngày|days?|d)(?:\s*(?:trước|ago))?(?:\s*[,·•].*)?$/
  );
  if (daysAgo) {
    const d = new Date(now);
    d.setDate(d.getDate() - Number(daysAgo[1]));
    return formatLocalYmd(d);
  }

  const viDate = s.match(/(\d{1,2})\s*tháng\s*(\d{1,2})(?:[\s,]+(\d{4}))?/);
  if (viDate) {
    const day = Number(viDate[1]);
    const month = Number(viDate[2]) - 1;
    const year = viDate[3] ? Number(viDate[3]) : now.getFullYear();
    return formatLocalYmd(new Date(year, month, day));
  }

  const slashDate = s.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (slashDate) {
    return formatLocalYmd(
      new Date(Number(slashDate[3]), Number(slashDate[2]) - 1, Number(slashDate[1]))
    );
  }

  const enMonths = {
    january: 0, jan: 0, february: 1, feb: 1, march: 2, mar: 2,
    april: 3, apr: 3, may: 4, june: 5, jun: 5, july: 6, jul: 6,
    august: 7, aug: 7, september: 8, sep: 8, october: 9, oct: 9,
    november: 10, nov: 10, december: 11, dec: 11,
  };
  const enMatch = s.match(
    /(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sep|october|oct|november|nov|december|dec)\s+(\d{1,2})(?:[\s,]+(\d{4}))?/
  );
  if (enMatch) {
    const month = enMonths[enMatch[1]];
    const day = Number(enMatch[2]);
    const year = enMatch[3] ? Number(enMatch[3]) : now.getFullYear();
    return formatLocalYmd(new Date(year, month, day));
  }

  return '';
}

function normalizePermalink(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl, 'https://www.facebook.com');
    const keepParams = ['story_fbid', 'id', 'fbid'];
    const nextParams = new URLSearchParams();
    for (const k of keepParams) {
      if (u.searchParams.has(k)) nextParams.set(k, u.searchParams.get(k));
    }
    const qs = nextParams.toString();
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}${qs ? '?' + qs : ''}`;
  } catch {
    return rawUrl.split('?')[0];
  }
}

function buildExternalKey(permalink, text, firstImg) {
  if (permalink) return `url:${permalink}`;
  const raw = `${(text || '').slice(0, 200)}|${(firstImg || '').split('?')[0]}`;
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  return `hash:${hash}`;
}

function normalizeMsgKey(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 55);
}

function extractPfbid(url) {
  const m = String(url || '').match(/pfbid[0-9A-Za-z]+/);
  return m ? m[0] : '';
}

function extractPcbPostId(url) {
  const m = String(url || '').match(
    /(?:set=pcb\.|story_fbid=|\/posts\/|\/videos\/|\/reel\/)(\d{8,})/
  );
  return m ? m[1] : '';
}

function createStoryDateStore() {
  return {
    byUrl: new Map(),
    byPfbid: new Map(),
    byPostId: new Map(),
    byMsg: new Map(),
    byMsgShort: new Map(),
  };
}

function extractStoryMetaFromJson(obj, store) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) extractStoryMetaFromJson(item, store);
    return;
  }

  let ct =
    typeof obj.creation_time === 'number' &&
    obj.creation_time > 1500000000 &&
    obj.creation_time < 2200000000
      ? obj.creation_time
      : null;

  let metaUrl = '';
  const metaList = obj.comet_sections?.context_layout?.story?.comet_sections?.metadata;
  if (Array.isArray(metaList)) {
    for (const m of metaList) {
      if (!ct && typeof m?.story?.creation_time === 'number') {
        ct = m.story.creation_time;
      }
      if (!metaUrl && m?.story?.url) {
        metaUrl = m.story.url;
      }
    }
  }

  if (ct) {
    const ymd = formatLocalYmd(new Date(ct * 1000));
    const url = obj.url || obj.wwwURL || obj.permalink_url || metaUrl || '';
    const postId = obj.post_id || obj.legacy_fbid || '';
    const msg =
      obj.message?.text ||
      obj.comet_sections?.content?.story?.message?.text ||
      obj.comet_sections?.content?.story?.comet_sections?.message?.story?.message?.text ||
      obj.comet_sections?.content?.story?.comet_sections?.message_container?.story?.message?.text ||
      '';

    if (url) {
      const norm = normalizePermalink(url);
      if (norm) store.byUrl.set(norm, ymd);
      const pfbid = extractPfbid(url);
      if (pfbid) store.byPfbid.set(pfbid, ymd);
      const pcb = extractPcbPostId(url);
      if (pcb) store.byPostId.set(pcb, ymd);
    }
    if (postId) {
      store.byPostId.set(String(postId), ymd);
    }
    if (msg) {
      const mk = normalizeMsgKey(msg);
      if (mk.length >= 12) {
        store.byMsg.set(mk, ymd);
        store.byMsgShort.set(mk.slice(0, 28), ymd);
      }
    }
  }

  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === 'object') extractStoryMetaFromJson(v, store);
  }
}

function lookupStoryDate(store, normUrl, text) {
  if (!store) return '';
  if (normUrl) {
    if (store.byUrl.has(normUrl)) return store.byUrl.get(normUrl);
    const pfbid = extractPfbid(normUrl);
    if (pfbid && store.byPfbid.has(pfbid)) return store.byPfbid.get(pfbid);
    const pcb = extractPcbPostId(normUrl);
    if (pcb && store.byPostId.has(pcb)) return store.byPostId.get(pcb);
  }
  const mk = normalizeMsgKey(text);
  if (mk.length >= 12) {
    if (store.byMsg.has(mk)) return store.byMsg.get(mk);
    const shortMk = mk.slice(0, 28);
    if (store.byMsgShort.has(shortMk)) return store.byMsgShort.get(shortMk);
  }
  return '';
}

async function downloadImages(page, postId, imageUrls) {
  if (!imageUrls || imageUrls.length === 0) return [];
  const dir = path.join(db.MEDIA_DIR, `post_${postId}`);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const saved = [];
  for (let i = 0; i < imageUrls.length; i++) {
    const url = imageUrls[i];
    try {
      const resp = await page.request.get(url, { timeout: 20000 });
      if (!resp.ok()) continue;
      const contentType = resp.headers()['content-type'] || '';
      let ext = 'jpg';
      if (contentType.includes('png')) ext = 'png';
      else if (contentType.includes('webp')) ext = 'webp';

      const filename = `img_${i + 1}.${ext}`;
      const absPath = path.join(dir, filename);
      const buffer = await resp.body();
      if (buffer && buffer.length > 1000) {
        fs.writeFileSync(absPath, buffer);
        saved.push({
          file: `post_${postId}/${filename}`,
          path: absPath,
        });
      }
    } catch {
      // skip failed image
    }
  }
  return saved;
}

async function expandVisibleSeeMore(page) {
  for (let pass = 0; pass < 2; pass++) {
    const clicked = await page
      .evaluate(() => {
        const rootSelectors = [
          '[data-pagelet^="TimelineFeedUnit"]',
          '[aria-posinset]',
          'div[role="article"]',
        ];
        let roots = [];
        for (const sel of rootSelectors) {
          const found = Array.from(document.querySelectorAll(sel));
          if (found.length > 0) {
            roots = found;
            break;
          }
        }
        if (roots.length === 0) roots = [document.body];

        let count = 0;
        for (const root of roots) {
          const btns = root.querySelectorAll(
            'div[role="button"], span[role="button"], a[role="button"]'
          );
          for (const el of btns) {
            if (el.dataset.seemoreTried === '1') continue;
            if (el.closest('[role="article"] [role="article"]')) continue;
            const txt = (el.innerText || el.textContent || '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (txt === 'xem thêm' || txt === 'see more') {
              el.dataset.seemoreTried = '1';
              try {
                el.click();
                count++;
              } catch {
                // ignore
              }
            }
          }
        }
        return count;
      })
      .catch(() => 0);

    if (clicked === 0) break;
    await human.randomDelay(250, 380);
  }
}

async function extractFeedPosts(page) {
  return await page.evaluate(() => {
    let containers = Array.from(
      document.querySelectorAll('[data-pagelet^="TimelineFeedUnit"]')
    );
    if (containers.length === 0) {
      containers = Array.from(document.querySelectorAll('[aria-posinset]'));
    }
    if (containers.length === 0) {
      containers = Array.from(
        document.querySelectorAll('div[role="article"]')
      ).filter((el) => !el.closest('[role="article"] [role="article"]'));
    }
    if (containers.length === 0) {
      const msgs = Array.from(
        document.querySelectorAll(
          '[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="story_message"]'
        )
      );
      const set = new Set();
      for (const m of msgs) {
        const box =
          m.closest('[data-pagelet]') ||
          m.closest('[role="article"]') ||
          m.parentElement?.parentElement;
        if (box) set.add(box);
      }
      containers = Array.from(set);
    }

    const results = [];
    for (const el of containers) {
      const msgEl =
        el.querySelector('[data-ad-preview="message"]') ||
        el.querySelector('[data-ad-comet-preview="message"]') ||
        el.querySelector('[data-ad-rendering-role="story_message"]');

      let text = '';
      if (msgEl) {
        text = msgEl.innerText || '';
      } else {
        const autoDivs = Array.from(el.querySelectorAll('div[dir="auto"]'));
        const chunks = [];
        for (const d of autoDivs) {
          if (d.closest('[role="article"] [role="article"]')) continue;
          const t = (d.innerText || '').trim();
          if (t.length > 15) chunks.push(t);
        }
        text = chunks.slice(0, 3).join('\n');
      }

      let permalink = '';
      const dateCandidates = [];
      const addDateCandidate = (val) => {
        const s = String(val || '').replace(/\s+/g, ' ').trim();
        if (
          s &&
          s.length <= 60 &&
          !/no photo description|may be an image|có thể là hình ảnh/i.test(s) &&
          !dateCandidates.includes(s)
        ) {
          dateCandidates.push(s);
        }
      };

      const links = Array.from(el.querySelectorAll('a[href]'));
      for (const a of links) {
        const href = a.getAttribute('href') || '';
        if (
          href.includes('/posts/') ||
          href.includes('/permalink/') ||
          href.includes('story_fbid=') ||
          href.includes('pfbid') ||
          href.includes('/photo/') ||
          href.includes('/videos/')
        ) {
          if (!permalink) permalink = a.href || href;
          if (!msgEl || !msgEl.contains(a)) {
            addDateCandidate(a.getAttribute('aria-label'));
            addDateCandidate(a.getAttribute('title'));
            addDateCandidate(a.innerText);
          }
        }
      }

      const headerEls = Array.from(
        el.querySelectorAll('abbr[title], span[aria-label]')
      );
      for (const hEl of headerEls) {
        if (msgEl && msgEl.contains(hEl)) continue;
        addDateCandidate(hEl.getAttribute('title'));
        addDateCandidate(hEl.getAttribute('aria-label'));
        addDateCandidate(hEl.innerText);
      }
      const rawDate = dateCandidates[0] || '';

      const headerLines = [];
      if (msgEl) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (msgEl.contains(node)) break;
          const t = (node.nodeValue || '').trim();
          if (t && t !== 'Facebook' && t !== '·' && t.length > 1) {
            headerLines.push(t);
          }
          if (headerLines.length >= 10) break;
        }
      }

      const isPinned = /bài viết đã ghim|pinned post|pinned/i.test(
        headerLines.slice(0, 5).join(' ')
      );

      const imgs = Array.from(el.querySelectorAll('img[src*="scontent"]'))
        .filter((img) => {
          if (img.closest('[role="article"] [role="article"]')) {
            return false;
          }
          const w = img.naturalWidth || img.width || 0;
          const h = img.naturalHeight || img.height || 0;
          return w >= 180 && h >= 180;
        })
        .map((img) => img.src);

      const cleanText = text
        .replace(/(\s*(?:Ẩn bớt|See less))+$/gi, '')
        .trim();
      const uniqueImgs = Array.from(new Set(imgs));
      if (!cleanText && uniqueImgs.length === 0) continue;

      results.push({
        text: cleanText,
        permalink,
        rawDate,
        dateCandidates,
        headerLines,
        isPinned,
        images: uniqueImgs,
        truncated: /(?:…|\.\.\.)\s*(?:Xem thêm|See more)$/i.test(cleanText),
      });
    }
    return results;
  });
}

async function scrapeSource(
  source,
  { onProgress, forceTodayToVault = false, isCancelled = null } = {}
) {
  const settings = db.getAllSettings();
  const headless = settings.headless === '1' || settings.scrape_headless === '1';

  let readerAccount = source.reader_account_id
    ? db.getAccountById(source.reader_account_id)
    : null;
  if (!readerAccount) {
    const all = db.listAccounts();
    readerAccount = all.find((a) => a.status === 'logged_in') || all[0];
  }
  if (!readerAccount) {
    throw new Error('Chưa có tài khoản Chrome nào để đọc bài nguồn.');
  }

  return await browserManager.withAccountLock(readerAccount.id, async () => {
    let keepOpen = false;
    const storyDateStore = createStoryDateStore();
    let page = null;
    const onGraphqlResponse = async (resp) => {
      try {
        if (!resp.url().includes('/api/graphql')) return;
        const txt = await resp.text();
        if (!txt.includes('creation_time')) return;
        for (const line of txt.split(/\r?\n/)) {
          const s = line.trim();
          if (!s.startsWith('{')) continue;
          try {
            extractStoryMetaFromJson(JSON.parse(s), storyDateStore);
          } catch {}
        }
      } catch {}
    };

    try {
      const context = await browserManager.launchContextForAccount(readerAccount, {
        headless,
      });
    page = await browserManager.getOrCreatePage(context);
    page.on('response', onGraphqlResponse);
    if (!headless) {
      await browserManager.bringPageToFront(page);
    }

    db.addLog(
      'info',
      'scraper',
      `Đang mở nguồn "${source.name}" bằng tài khoản "${readerAccount.name}"...`
    );

    await page.goto(source.url, {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    if (!headless && settings.show_mouse_cursor !== '0') {
      await human.attachVisualCursor(page);
    }
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    await page
      .waitForSelector(
        '[data-pagelet^="TimelineFeedUnit"], [aria-posinset], [data-ad-preview="message"], [data-ad-rendering-role="story_message"], div[role="article"]',
        { timeout: 12000 }
      )
      .catch(() => {});
    await human.randomDelay(1500, 2500);

    db.addLog('info', 'scraper', `Đã vào trang: ${page.url()}`);

    const authState = await browserManager.detectAuthState(page);
    if (authState !== 'logged_in') {
      keepOpen = true;
      db.updateAccount(readerAccount.id, {
        status: authState,
        last_checked_at: new Date().toISOString(),
      });
      throw new Error(
        `Tài khoản "${readerAccount.name}" chưa sẵn sàng (${authState}). Hãy mở Chrome đăng nhập lại.`
      );
    }

    const landedUrl = page.url();
    const scriptJsonList = await page
      .evaluate(() =>
        Array.from(document.querySelectorAll('script[type="application/json"]'))
          .map((s) => s.textContent || '')
          .filter((t) => t.includes('creation_time'))
      )
      .catch(() => []);
    for (const rawJson of scriptJsonList) {
      try {
        extractStoryMetaFromJson(JSON.parse(rawJson), storyDateStore);
      } catch {}
    }

    const basePath = (() => {
      try {
        return new URL(landedUrl).pathname.replace(/\/+$/, '').toLowerCase();
      } catch {
        return '';
      }
    })();

    const scanMode = forceTodayToVault ? 'today' : source.scan_mode || 'latest';
    const useDateFilter = scanMode === 'today' || scanMode === 'date_range';
    const maxPosts = useDateFilter
      ? Math.max(Number(source.max_posts_per_scan) || 60, 80)
      : Number(source.max_posts_per_scan) || 5;
    const { todayYmd, startIso, endIso } = db.getLocalDayBoundsIso();
    const effectiveFrom =
      scanMode === 'today'
        ? todayYmd
        : scanMode === 'date_range'
        ? source.scan_date_from || ''
        : '';
    const effectiveTo =
      scanMode === 'today'
        ? todayYmd
        : scanMode === 'date_range'
        ? source.scan_date_to || ''
        : '';

    const maxRounds = useDateFilter ? 45 : Math.min(maxPosts * 2 + 3, 25);
    const maxEmptyRounds = useDateFilter ? 5 : 4;
    let scanned = 0;
    let inserted = 0;
    let savedToVault = 0;
    let todayOnlyDuplicate = 0;
    let skipped = 0;
    let skippedNoImage = 0;
    let skippedNonBds = 0;
    let skippedWatermark = 0;
    let skippedNoDate = 0;
    let emptyRounds = 0;
    let olderStreak = 0;
    const existingPostsForDedup = db.listPosts({ limit: 2000 }).map((p) => ({
      id: p.id,
      content_hash: p.content_hash,
      original_text: p.original_text,
      post_date: p.post_date || '',
      _spec: deduper.extractBdsSpecs(p.original_text || ''),
    }));
    let reachedOlderLimit = false;
    const seenKeys = new Set();

    for (let round = 0; round < maxRounds; round++) {
      if (scanned >= maxPosts || reachedOlderLimit) break;
      if (typeof isCancelled === 'function' && isCancelled()) {
        db.addLog('warn', 'scraper', `Đã dừng quét "${source.name}" theo yêu cầu.`);
        break;
      }

      const curUrl = page.url();
      const curPath = (() => {
        try {
          return new URL(curUrl).pathname.replace(/\/+$/, '').toLowerCase();
        } catch {
          return '';
        }
      })();
      if (
        basePath &&
        curPath !== basePath &&
        (curPath.includes('/photo') ||
          curPath.includes('/posts/') ||
          curPath.includes('/reel') ||
          curPath.includes('/watch') ||
          !curPath.startsWith(basePath))
      ) {
        db.addLog(
          'warn',
          'scraper',
          `Trang bị chuyển hướng (${curUrl}), tự quay lại nguồn "${source.name}"...`
        );
        await page.keyboard.press('Escape').catch(() => {});
        await page
          .goBack({ waitUntil: 'domcontentloaded', timeout: 10000 })
          .catch(async () => {
            await page
              .goto(landedUrl, { waitUntil: 'domcontentloaded', timeout: 30000 })
              .catch(() => {});
          });
        await human.randomDelay(800, 1200);
      }

      const beforeScanned = scanned;
      await expandVisibleSeeMore(page);
      const candidates = await extractFeedPosts(page);

      for (const extracted of candidates) {
        if (scanned >= maxPosts || reachedOlderLimit) break;
        if (typeof isCancelled === 'function' && isCancelled()) break;
        try {
          if (extracted.truncated) {
            db.addLog(
              'warn',
              'scraper',
              `Bài viết vẫn bị rút gọn "Xem thêm" (${extracted.text.slice(0, 50)}...)`
            );
          }

          const normUrl = normalizePermalink(extracted.permalink);
          const extKey = buildExternalKey(
            normUrl,
            extracted.text,
            extracted.images[0]
          );

          if (seenKeys.has(extKey)) continue;
          seenKeys.add(extKey);

          let postDate = lookupStoryDate(storyDateStore, normUrl, extracted.text);
          if (!postDate) postDate = parseFacebookDate(extracted.rawDate);
          if (!postDate && Array.isArray(extracted.dateCandidates)) {
            for (const cand of extracted.dateCandidates) {
              const d = parseFacebookDate(cand);
              if (d) {
                postDate = d;
                break;
              }
            }
          }
          if (!postDate && Array.isArray(extracted.headerLines)) {
            for (const line of extracted.headerLines) {
              const d = parseFacebookDate(line);
              if (d) {
                postDate = d;
                break;
              }
            }
          }

          if (useDateFilter) {
            if (!postDate) {
              skippedNoDate++;
              continue;
            }
            if (effectiveTo && postDate > effectiveTo) {
              continue;
            }
            if (effectiveFrom && postDate < effectiveFrom) {
              if (!extracted.isPinned) {
                olderStreak++;
                if (olderStreak >= 3) {
                  reachedOlderLimit = true;
                  db.addLog(
                    'info',
                    'scraper',
                    `Đã qua mốc ngày ${effectiveFrom} (gặp bài ngày ${postDate}), kết thúc quét.`
                  );
                  break;
                }
              }
              continue;
            }
            olderStreak = 0;
          }

          scanned++;

          if (!extracted.images || extracted.images.length === 0) {
            skippedNoImage++;
            continue;
          }

          if (!rewriter.isRealEstatePost(extracted.text)) {
            skippedNonBds++;
            continue;
          }

          const contentHash = db.buildContentHash(extracted.text);
          const effectivePostDate = postDate || todayYmd;
          let isDuplicateOfOld = false;
          let existingOldByUrl = null;
          let finalExtKey = extKey;
          if (useDateFilter) {
            const alreadyOnTargetDate =
              forceTodayToVault || scanMode === 'today'
                ? db.getTodayPostByKeyOrHash(
                    extKey,
                    contentHash,
                    todayYmd,
                    startIso,
                    endIso
                  )
                : db.getPostByKeyOrHashOnDate(
                    extKey,
                    contentHash,
                    effectivePostDate
                  );
            const sameDayPosts = existingPostsForDedup.filter(
              (p) => p.post_date === effectivePostDate
            );
            const sameDaySmartDup = deduper.findDuplicateInList(
              extracted.text,
              sameDayPosts,
              contentHash
            );
            if (alreadyOnTargetDate || sameDaySmartDup) {
              skipped++;
              if (onProgress) {
                onProgress({
                  round,
                  scanned,
                  inserted,
                  savedToVault,
                  todayOnlyDuplicate,
                  skipped,
                  maxPosts,
                });
              }
              continue;
            }
            existingOldByUrl = db.getPostByExternalKey(extKey);
            if (existingOldByUrl) {
              finalExtKey = `${extKey}#date:${effectivePostDate}`;
              if (db.getPostByExternalKey(finalExtKey)) {
                skipped++;
                continue;
              }
            }
            const existingOldByHash = db.getPostByContentHash(contentHash);
            const smartDupOld = deduper.findDuplicateInList(
              extracted.text,
              existingPostsForDedup,
              contentHash
            );
            isDuplicateOfOld = Boolean(
              existingOldByUrl || existingOldByHash || smartDupOld
            );
          } else {
            const smartDup = deduper.findDuplicateInList(
              extracted.text,
              existingPostsForDedup,
              contentHash
            );
            if (
              db.getPostByExternalKey(extKey) ||
              db.getPostByContentHash(contentHash) ||
              smartDup
            ) {
              skipped++;
              if (onProgress) {
                onProgress({ round, scanned, inserted, skipped, maxPosts });
              }
              continue;
            }
          }

          const rewriteMode = settings.default_rewrite_mode || 'rule';
          const editedText = await rewriter.processPostText(extracted.text, {
            mode: rewriteMode,
            settings,
          });

          const autoApprove = settings.auto_approve_scraped === '1';
          const created = db.createPost({
            source_id: source.id,
            external_key: finalExtKey,
            source_url: normUrl || page.url() || source.url,
            original_text: extracted.text,
            edited_text: editedText,
            images_json: '[]',
            status: autoApprove ? 'approved' : 'pending',
            is_saved: useDateFilter ? (isDuplicateOfOld ? 0 : 1) : 0,
            post_date: postDate || '',
          });

          const savedImages = await downloadImages(
            page,
            created.id,
            extracted.images
          );
          if (savedImages.length === 0) {
            db.deletePost(created.id);
            skippedNoImage++;
            continue;
          }
          let finalImages = savedImages;
          if (settings.filter_image_watermark !== '0') {
            const wmRes = await imageFilter.scanImagesForWatermarks(
              savedImages.map((img) => img.path),
              settings
            );
            if (wmRes.hasWatermark) {
              const reasonStr = Array.from(
                new Set(wmRes.flaggedImages.flatMap((x) => x.reasons))
              )
                .slice(0, 4)
                .join(', ');
              const action = settings.watermark_action || 'skip_post';
              if (action === 'drop_images') {
                const cleanSet = new Set(wmRes.cleanPaths);
                for (const img of savedImages) {
                  if (!cleanSet.has(img.path)) {
                    try { fs.unlinkSync(img.path); } catch {}
                  }
                }
                finalImages = savedImages.filter((img) => cleanSet.has(img.path));
                if (finalImages.length === 0) {
                  db.deletePost(created.id);
                  try {
                    fs.rmSync(path.join(db.MEDIA_DIR, `post_${created.id}`), {
                      recursive: true,
                      force: true,
                    });
                  } catch {}
                  skippedWatermark++;
                  db.addLog(
                    'warn',
                    'scraper',
                    `🚫 Bỏ qua bài viết vì toàn bộ ảnh dính logo/SĐT bên khác (${reasonStr}).`
                  );
                  continue;
                }
                db.addLog(
                  'info',
                  'scraper',
                  `🧹 Đã lọc bỏ ${wmRes.flaggedImages.length} ảnh dính logo/SĐT trên bài #${created.id} (${reasonStr}).`
                );
              } else {
                db.deletePost(created.id);
                try {
                  fs.rmSync(path.join(db.MEDIA_DIR, `post_${created.id}`), {
                    recursive: true,
                    force: true,
                  });
                } catch {}
                skippedWatermark++;
                db.addLog(
                  'warn',
                  'scraper',
                  `🚫 Bỏ qua bài viết vì ảnh dính logo/SĐT bên khác (${reasonStr}).`
                );
                continue;
              }
            }
          }
          db.updatePost(created.id, {
            images_json: JSON.stringify(finalImages),
          });

          if (autoApprove) {
            const dests = db.listDestinations().filter((d) => d.enabled === 1);
            for (const dest of dests) {
              const finalText = await rewriter.processPostText(
                editedText || extracted.text,
                {
                  mode: dest.rewrite_mode || 'rule',
                  settings,
                  destination: dest,
                }
              );
              db.createOrGetJob({
                post_id: created.id,
                destination_id: dest.id,
                final_text: finalText,
              });
            }
          }

          inserted++;
          existingPostsForDedup.push({
            id: created.id,
            content_hash: contentHash,
            original_text: extracted.text,
            post_date: effectivePostDate,
            _spec: deduper.extractBdsSpecs(extracted.text),
          });
          if (useDateFilter) {
            if (isDuplicateOfOld) todayOnlyDuplicate++;
            else savedToVault++;
          }
          db.addLog(
            'info',
            'scraper',
            `Đã lưu bài #${created.id} từ "${source.name}" (${savedImages.length} ảnh)${
              forceTodayToVault
                ? isDuplicateOfOld
                  ? ' [Đã quét hôm nay - trùng kho cũ]'
                  : ' [Mới + Lưu Kho bài]'
                : ''
            }.`
          );
          if (onProgress) {
            onProgress({
              round,
              scanned,
              inserted,
              savedToVault,
              todayOnlyDuplicate,
              skipped,
              maxPosts,
            });
          }
        } catch (err) {
          db.addLog('warn', 'scraper', `Lỗi đọc 1 bài viết: ${err.message}`);
        }
      }

      if (scanned >= maxPosts) break;

      if (scanned === beforeScanned) {
        emptyRounds++;
        if (emptyRounds >= maxEmptyRounds) {
          db.addLog(
            'info',
            'scraper',
            `Không tìm thấy thêm bài mới sau ${maxEmptyRounds} lần cuộn, kết thúc quét.`
          );
          break;
        }
      } else {
        emptyRounds = 0;
      }

      const prevY = await page.evaluate(() => window.scrollY).catch(() => 0);
      await page
        .evaluate(() => {
          window.scrollBy({ top: 1500, behavior: 'smooth' });
        })
        .catch(() => {});
      await human.randomDelay(320, 500);
      const newY = await page.evaluate(() => window.scrollY).catch(() => 0);
      if (newY <= prevY + 50) {
        await page
          .evaluate(() => {
            window.scrollTo(0, document.documentElement.scrollHeight);
          })
          .catch(() => {});
      }
      if (scanned === beforeScanned) {
        await human.randomDelay(1600, 2300);
      } else {
        await (headless ? human.randomDelay(900, 1300) : human.randomDelay(1400, 2000));
      }
    }

    db.updateSource(source.id, {
      last_scanned_at: new Date().toISOString(),
    });
    db.addLog(
      'info',
      'scraper',
      forceTodayToVault
        ? `Quét xong hôm nay "${source.name}": lưu ${inserted} bài (${savedToVault} bài mới vào Kho, ${todayOnlyDuplicate} bài trùng cũ chỉ lưu mục Hôm nay), bỏ qua đã quét ${skipped}, không ảnh ${skippedNoImage}, không phải BĐS ${skippedNonBds}, dính logo ${skippedWatermark}.`
        : `Quét xong "${source.name}": lưu mới ${inserted} bài, bỏ qua trùng ${skipped}, không ảnh ${skippedNoImage}, không phải BĐS ${skippedNonBds}, dính logo ${skippedWatermark}.`
    );

    return {
      scanned,
      inserted,
      savedToVault,
      todayOnlyDuplicate,
      skipped,
      skippedNoImage,
      skippedNonBds,
      skippedWatermark,
    };
    } finally {
      if (page) {
        page.off('response', onGraphqlResponse);
      }
      if (!keepOpen) {
        await browserManager.closeAccountBrowser(readerAccount.id);
      }
    }
  });
}

module.exports = {
  scrapeSource,
  parseFacebookDate,
  createStoryDateStore,
  extractStoryMetaFromJson,
  lookupStoryDate,
};
