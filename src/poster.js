const fs = require('fs');
const path = require('path');
const db = require('./db');
const human = require('./human');
const browserManager = require('./browserManager');
const rewriter = require('./rewriter');

function stripGroupSearchSymbols(name) {
  return String(name || '')
    .normalize('NFC')
    .replace(/[✓✔✅☑️○⃝\u20DD\uFE0F\u200D\p{Extended_Pictographic}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function actionPause(page, baseMs, { speed = 'normal', wander = true } = {}) {
  const ms = Math.max(300, Number(baseMs) || 1500);
  const min = Math.round(ms * 0.85);
  const max = Math.round(ms * 1.25);
  const duration = Math.floor(min + Math.random() * (max - min + 1));
  if (wander && page) {
    return await human.humanWander(page, duration, speed);
  }
  return await new Promise((resolve) => setTimeout(resolve, duration));
}

async function isShareDisabled(shareBtn) {
  return await shareBtn
    .evaluate((el) => {
      if (!el) return false;
      if (el.getAttribute('aria-disabled') === 'true') return true;
      if (el.getAttribute('tabindex') === '-1') return true;
      const st = window.getComputedStyle(el);
      if (st.pointerEvents === 'none') return true;
      if (parseFloat(st.opacity || '1') < 0.7) return true;
      return false;
    })
    .catch(() => false);
}

async function disableConflictingCtaTiles(
  page,
  shareBtn,
  { speed = 'normal', actionDelayMs = 1500, wander = true } = {}
) {
  const disabledLabels = [];
  let stillDisabled = await isShareDisabled(shareBtn);

  for (let pass = 0; pass < 2; pass++) {
    if (pass === 1) {
      if (!stillDisabled) break;
      await new Promise((r) => setTimeout(r, 800));
    }

    const activeIndices = await page
      .evaluate(() => {
      const targetLabels = new Set([
        'nhận tin nhắn',
        'nhận tin nhắn whatsapp',
        'nhận cuộc gọi',
        'get messages',
        'get whatsapp messages',
        'get calls',
      ]);
      const btns = Array.from(
        document.querySelectorAll('div[role="button"], button')
      );
      const found = [];
      let idxCounter = 0;
      for (const el of btns) {
        const rect = el.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) continue;
        const txt = (el.innerText || el.textContent || '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        const ariaLbl = (el.getAttribute('aria-label') || '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        if (!targetLabels.has(txt) && !targetLabels.has(ariaLbl)) continue;

        const pressed =
          el.getAttribute('aria-pressed') === 'true' ||
          el.getAttribute('aria-checked') === 'true' ||
          el.getAttribute('aria-selected') === 'true';

        const isShadedColor = (bg) => {
          const m = String(bg || '').match(
            /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/
          );
          if (!m) return false;
          const r = Number(m[1]);
          const g = Number(m[2]);
          const b = Number(m[3]);
          const a = m[4] !== undefined ? Number(m[4]) : 1;
          return a > 0.05 && (r < 245 || g < 245 || b < 245);
        };

        const shadedBg = [el, ...Array.from(el.querySelectorAll('div'))].some(
          (node) => isShadedColor(window.getComputedStyle(node).backgroundColor)
        );

        if (pressed || shadedBg) {
          const marker = String(idxCounter++);
          el.setAttribute('data-cta-disable-idx', marker);
          found.push({
            marker,
            label: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(),
          });
        }
      }
      return found;
    })
    .catch(() => []);

    for (const item of activeIndices) {
      const tile = page
        .locator(`[data-cta-disable-idx="${item.marker}"]`)
        .first();
      if ((await tile.count().catch(() => 0)) > 0) {
        await tile
          .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
          .catch(() => {});
        await human.humanClick(page, tile, { speed }).catch(async () => {
          await tile.evaluate((el) => el.click()).catch(() => {});
        });
        disabledLabels.push(item.label);
        db.addLog(
          'info',
          'poster',
          `Đã tự tắt "${item.label}" để mở khóa tính năng Chia sẻ lên nhóm.`
        );
        await actionPause(page, Math.min(actionDelayMs, 900), { speed, wander });
      }
    }

    await page
      .evaluate(() => {
        document
          .querySelectorAll('[data-cta-disable-idx]')
          .forEach((el) => el.removeAttribute('data-cta-disable-idx'));
      })
      .catch(() => {});

    stillDisabled = await isShareDisabled(shareBtn);
    if (stillDisabled && activeIndices.length > 0) {
      for (let w = 0; w < 10; w++) {
        await new Promise((r) => setTimeout(r, 250));
        stillDisabled = await isShareDisabled(shareBtn);
        if (!stillDisabled) break;
      }
    }
    if (!stillDisabled) break;
  }
  return { unlocked: !stillDisabled, disabledLabels };
}

async function selectShareGroups(
  page,
  shareGroups,
  speed,
  actionDelayMs = 1500,
  wander = true
) {
  if (!shareGroups || shareGroups.length === 0) return [];

  const shareBtn = page
    .locator(
      'div[role="button"]:has-text("Chia sẻ lên nhóm"), div[role="button"]:has-text("Share to groups")'
    )
    .first();
  await shareBtn.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  // Cho Facebook thêm nhịp ngắn sau khi up ảnh để xử lý xong auto-enable CTA (Get messages)
  await new Promise((r) => setTimeout(r, 1200));

  const firstGroupRow = page
    .locator('div[role="button"]:has(input[type="checkbox"])')
    .first();

  let groupDialogOpened = false;
  for (let openAttempt = 1; openAttempt <= 3; openAttempt++) {
    const ctaRes = await disableConflictingCtaTiles(page, shareBtn, {
      speed,
      actionDelayMs,
      wander,
    });
    if (!ctaRes.unlocked) {
      if (openAttempt < 3) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      db.addLog(
        'warn',
        'poster',
        'Tính năng "Chia sẻ lên nhóm" vẫn đang bị Facebook khóa cho bài này, bỏ qua chia sẻ nhóm và tiếp tục đăng bài.'
      );
      return [];
    }

    await shareBtn
      .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      .catch(() => {});
    await human.humanClick(page, shareBtn, { speed });
    await actionPause(page, actionDelayMs, { speed, wander });

    const opened = await firstGroupRow
      .waitFor({ state: 'visible', timeout: openAttempt < 3 ? 8000 : 15000 })
      .then(() => true)
      .catch(() => false);
    if (opened) {
      groupDialogOpened = true;
      break;
    }

    const noGroupsNotice = await page
      .evaluate(() => {
        const txt = (document.body.innerText || '').toLowerCase();
        return /chưa tham gia nhóm|không có nhóm|no groups to show|haven't joined any groups/i.test(
          txt
        );
      })
      .catch(() => false);
    if (noGroupsNotice) {
      db.addLog(
        'warn',
        'poster',
        'Tài khoản chưa tham gia nhóm nào để chia sẻ, bỏ qua chia sẻ nhóm và tiếp tục đăng bài.'
      );
      return [];
    }

    db.addLog(
      'info',
      'poster',
      `Chưa thấy danh sách nhóm sau khi bấm "Chia sẻ lên nhóm" (lần ${openAttempt}/3), thử kiểm tra lại...`
    );
  }

  if (!groupDialogOpened) {
    throw new Error('Không mở được danh sách chọn nhóm sau 3 lần thử.');
  }

  const remainingTargets = [];
  for (const raw of shareGroups) {
    const clean = String(raw || '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) continue;
    remainingTargets.push({
      raw: clean,
      cleanLower: clean.toLowerCase(),
      strippedLower: stripGroupSearchSymbols(clean).toLowerCase(),
    });
  }

  const selectedGroups = [];
  let prevScrollTop = -1;
  let prevRowCount = -1;
  let stuckRounds = 0;

  for (let round = 0; round < 30 && remainingTargets.length > 0; round++) {
    const rows = await page
      .evaluate(() => {
        const list = Array.from(
          document.querySelectorAll('div[role="button"]')
        ).filter((el) => el.querySelector('input[type="checkbox"]'));
        return list.map((el, idx) => {
          el.setAttribute('data-fb-grp-row', String(idx));
          const cb = el.querySelector('input[type="checkbox"]');
          const firstLine = (
            (el.innerText || '')
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)[0] || ''
          )
            .normalize('NFC')
            .replace(/\s+/g, ' ')
            .trim();
          return {
            idx,
            firstLine,
            checked: Boolean(cb && cb.checked),
          };
        });
      })
      .catch(() => []);

    const claimedRowIdx = new Set();
    const matchedPairs = [];

    // Pass 1: exact NFC match
    for (let tIdx = remainingTargets.length - 1; tIdx >= 0; tIdx--) {
      const target = remainingTargets[tIdx];
      const hit = rows.find(
        (r) =>
          !claimedRowIdx.has(r.idx) &&
          r.firstLine.toLowerCase() === target.cleanLower
      );
      if (hit) {
        claimedRowIdx.add(hit.idx);
        matchedPairs.push({ row: hit, target });
        remainingTargets.splice(tIdx, 1);
      }
    }

    // Pass 2: stripped-symbols exact match
    for (let tIdx = remainingTargets.length - 1; tIdx >= 0; tIdx--) {
      const target = remainingTargets[tIdx];
      const hit = rows.find(
        (r) =>
          !claimedRowIdx.has(r.idx) &&
          stripGroupSearchSymbols(r.firstLine).toLowerCase() ===
            target.strippedLower
      );
      if (hit) {
        claimedRowIdx.add(hit.idx);
        matchedPairs.push({ row: hit, target });
        remainingTargets.splice(tIdx, 1);
      }
    }

    for (const { row, target } of matchedPairs) {
      if (!row.checked) {
        const rowLoc = page
          .locator(`[data-fb-grp-row="${row.idx}"]`)
          .first();
        await rowLoc
          .evaluate((el) =>
            el.scrollIntoView({ block: 'center', behavior: 'instant' })
          )
          .catch(() => {});
        await human.randomDelay(120, 220);
        await human.humanClick(page, rowLoc, { speed }).catch(async () => {
          await rowLoc.click({ timeout: 3000 }).catch(() => {});
        });
        await actionPause(page, Math.min(actionDelayMs, 900), {
          speed,
          wander,
        });
      }
      selectedGroups.push(target.raw);
    }

    if (remainingTargets.length === 0) break;

    const scrollInfo = await page
      .evaluate(() => {
        const first = document.querySelector('[data-fb-grp-row="0"]');
        let cur = first ? first.parentElement : null;
        let scroller = null;
        while (cur && cur !== document.body) {
          const st = window.getComputedStyle(cur);
          if (
            (st.overflowY === 'auto' || st.overflowY === 'scroll') &&
            cur.scrollHeight > cur.clientHeight + 20
          ) {
            scroller = cur;
            break;
          }
          cur = cur.parentElement;
        }
        if (!scroller) return { scrollTop: 0, moved: false };
        const before = scroller.scrollTop;
        const step = Math.max(320, Math.round(scroller.clientHeight * 0.78));
        scroller.scrollBy({ top: step, behavior: 'smooth' });
        return { scrollTop: before, moved: true };
      })
      .catch(() => ({ scrollTop: 0, moved: false }));

    await human.randomDelay(700, 1050);

    if (scrollInfo.scrollTop === prevScrollTop && rows.length === prevRowCount) {
      stuckRounds++;
      if (stuckRounds >= 3) break;
    } else {
      stuckRounds = 0;
    }
    prevScrollTop = scrollInfo.scrollTop;
    prevRowCount = rows.length;
  }

  await page
    .evaluate(() => {
      document
        .querySelectorAll('[data-fb-grp-row]')
        .forEach((el) => el.removeAttribute('data-fb-grp-row'));
    })
    .catch(() => {});

  for (const t of remainingTargets) {
    db.addLog(
      'warn',
      'poster',
      `Không tìm thấy nhóm "${t.raw}" trong danh sách Chia sẻ lên nhóm.`
    );
  }

  const doneBtn = page
    .locator(
      'div[role="button"][aria-label="Xong"], div[role="button"][aria-label="Done"], div[role="button"]:text-is("Xong"), div[role="button"]:text-is("Done")'
    )
    .first();
  await human.humanClick(page, doneBtn, { speed });
  await actionPause(page, actionDelayMs, { speed, wander });

  db.addLog(
    'info',
    'poster',
    `Đã chọn ${selectedGroups.length}/${shareGroups.length} nhóm để chia sẻ chéo.`
  );
  return selectedGroups;
}

async function executePostJob(
  jobId,
  {
    dryRun = false,
    overrideShareGroups = null,
    overrideActionDelaySec = null,
    keepBrowserOpen = false,
    isStopRequested = null,
  } = {}
) {
  const job = db.getJobById(jobId);
  if (!job) throw new Error(`Không tìm thấy job #${jobId}`);

  const post = db.getPostById(job.post_id);
  const destination = db.getDestinationById(job.destination_id);
  if (!post || !destination) {
    throw new Error('Thiếu thông tin bài viết hoặc đích đăng.');
  }

  const account = db.getAccountById(destination.account_id);
  if (!account) {
    throw new Error(
      `Không tìm thấy tài khoản Chrome cho đích "${destination.name}".`
    );
  }

  const settings = db.getAllSettings();
  const speed = settings.mouse_speed || 'normal';
  const headless = settings.headless === '1';
  const showCursor = settings.show_mouse_cursor !== '0';
  const wanderEnabled = settings.mouse_wander_enabled !== '0';
  const actionDelaySec =
    overrideActionDelaySec !== null
      ? Number(overrideActionDelaySec)
      : Number(settings.post_action_delay_sec) || 2;
  const actionDelayMs = Math.max(300, Math.round(actionDelaySec * 1000));
  const shareGroups = Array.isArray(overrideShareGroups)
    ? overrideShareGroups.filter(Boolean)
    : db
        .safeJsonParse(destination.share_groups_json || '[]', [])
        .filter(Boolean);

  if (!dryRun) {
    db.updateJob(job.id, { status: 'running', error_message: '' });
  }

  const checkSafeStop = () =>
    Boolean(!dryRun && typeof isStopRequested === 'function' && isStopRequested());
  const abortAtSafePoint = () => {
    if (!dryRun) {
      db.updateJob(job.id, { status: 'queued', error_message: '' });
    }
    db.addLog(
      'info',
      'poster',
      `⏸️ Dừng an toàn trước khi bấm Đăng bài #${post.id}.`
    );
    return {
      ok: false,
      status: 'stopped_safely',
      message: 'Đã dừng an toàn trước khi bấm Đăng.',
    };
  };

  return await browserManager.withAccountLock(account.id, async () => {
    let keepOpen = Boolean(dryRun || keepBrowserOpen);
    try {
      const runHeadless = dryRun ? false : headless;
      const context = await browserManager.launchContextForAccount(account, {
        headless: runHeadless,
      });
      const page = await browserManager.getOrCreatePage(context);
      if (!runHeadless) {
        await browserManager.bringPageToFront(page);
      }

      const destUrl = (destination.url || '').trim();
      const isDefaultProfileUrl =
        !destUrl ||
        destUrl.includes('/me') ||
        destUrl.includes('/post/create');
      const usePostCreatePage =
        (destination.type === 'profile' && isDefaultProfileUrl) ||
        shareGroups.length > 0;

      const initialUrl =
        destination.type === 'page' && destUrl
          ? destUrl
          : usePostCreatePage
          ? 'https://www.facebook.com/post/create'
          : destUrl || 'https://www.facebook.com/me';

      db.addLog(
        'info',
        'poster',
        `${dryRun ? '[ĐIỀN THỬ] ' : ''}Đang mở "${destination.name}" (${initialUrl})...`
      );

      await page.goto(initialUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 45000,
      });
      if (!runHeadless) {
        await browserManager.bringPageToFront(page);
        if (showCursor) await human.attachVisualCursor(page);
      }
      await actionPause(page, 2500, { speed, wander: wanderEnabled });

      const hasPageError = await page
        .evaluate(() =>
          /trang này hiện không hiển thị|this page isn't available/i.test(
            document.body?.innerText || ''
          )
        )
        .catch(() => false);
      if (hasPageError) {
        db.addLog(
          'warn',
          'poster',
          'Facebook báo "Trang này hiện không hiển thị", đang tự tải lại trang...'
        );
        const reloadBtn = page
          .locator('div[role="button"]:has-text("Tải lại trang"), div[role="button"]:has-text("Reload Page")')
          .first();
        if (await reloadBtn.isVisible().catch(() => false)) {
          await reloadBtn.click().catch(() => {});
        } else {
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        }
        await actionPause(page, 2500, { speed, wander: wanderEnabled });
        if (!runHeadless && showCursor) {
          await human.attachVisualCursor(page).catch(() => {});
        }
      }

      const authState = await browserManager.detectAuthState(page);
      if (authState !== 'logged_in') {
        keepOpen = true;
        db.updateAccount(account.id, {
          status: authState,
          last_checked_at: new Date().toISOString(),
        });
        const msg =
          authState === 'checkpoint'
            ? `Tài khoản "${account.name}" gặp checkpoint/xác minh trên Facebook. Vui lòng xác minh thủ công trên cửa sổ Chrome.`
            : `Tài khoản "${account.name}" chưa đăng nhập.`;
        if (!dryRun) {
          db.updateJob(job.id, {
            status: 'paused_checkpoint',
            error_message: msg,
          });
        }
        db.addLog('warn', 'poster', msg);
        return { ok: false, status: 'paused_checkpoint', message: msg };
      }

      if (checkSafeStop()) return abortAtSafePoint();

      // If destination is a Page, check for Switch Page button
      if (destination.type === 'page') {
        const switchBtn = page
          .locator(
            'div[role="button"]:has-text("Chuyển ngay"), div[role="button"]:has-text("Chuyển"), div[role="button"]:has-text("Switch Now"), div[role="button"]:has-text("Switch")'
          )
          .first();
        if (await switchBtn.isVisible().catch(() => false)) {
          db.addLog(
            'info',
            'poster',
            `Đang chuyển sang tư cách Page "${destination.name}"...`
          );
          await human.humanClick(page, switchBtn, { speed });
          await human.randomDelay(3000, 4500);
        }

        if (usePostCreatePage && !page.url().includes('/post/create')) {
          await page.goto('https://www.facebook.com/post/create', {
            waitUntil: 'domcontentloaded',
            timeout: 45000,
          });
          if (!runHeadless && showCursor) {
            await human.attachVisualCursor(page);
          }
          await actionPause(page, 2500, { speed, wander: wanderEnabled });

      const hasPageError = await page
        .evaluate(() =>
          /trang này hiện không hiển thị|this page isn't available/i.test(
            document.body?.innerText || ''
          )
        )
        .catch(() => false);
      if (hasPageError) {
        db.addLog(
          'warn',
          'poster',
          'Facebook báo "Trang này hiện không hiển thị", đang tự tải lại trang...'
        );
        const reloadBtn = page
          .locator('div[role="button"]:has-text("Tải lại trang"), div[role="button"]:has-text("Reload Page")')
          .first();
        if (await reloadBtn.isVisible().catch(() => false)) {
          await reloadBtn.click().catch(() => {});
        } else {
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
        }
        await actionPause(page, 2500, { speed, wander: wanderEnabled });
        if (!runHeadless && showCursor) {
          await human.attachVisualCursor(page).catch(() => {});
        }
      }
        }
      }

      const images = db.safeJsonParse(post.images_json, []);
      const validPaths = images
        .map((img) => {
          if (img.path && fs.existsSync(img.path)) return img.path;
          if (img.file) {
            const fallback = path.join(db.MEDIA_DIR, img.file);
            if (fs.existsSync(fallback)) return fallback;
          }
          return null;
        })
        .filter(Boolean);

      let selectedGroups = [];

      let textToPost = job.final_text || '';
      if (textToPost.trim()) {
        const phoneGuard = rewriter.sanitizeForeignPhones(textToPost, settings);
        if (phoneGuard.removedPhones.length > 0) {
          textToPost = phoneGuard.text;
          if (!dryRun) {
            db.updateJob(job.id, { final_text: textToPost });
          }
          db.addLog(
            'warn',
            'poster',
            `🛡️ Đã tự động chặn và xóa SĐT lạ (${phoneGuard.removedPhones.join(', ')}) trước khi đăng bài #${post.id}.`
          );
        }
      }

      if (usePostCreatePage) {
        const textbox = page
          .locator('div[role="textbox"][contenteditable="true"]')
          .first();
        await human.humanClick(page, textbox, { speed });
        await actionPause(page, actionDelayMs, { speed, wander: wanderEnabled });

        if (textToPost && textToPost.trim()) {
          await human.humanType(page, textToPost, speed);
          await actionPause(page, actionDelayMs, { speed, wander: wanderEnabled });
        }

        if (validPaths.length > 0) {
          if (checkSafeStop()) return abortAtSafePoint();
          const fileInput = page
            .locator('input[type="file"][accept*="image"]')
            .first();
          await fileInput.setInputFiles(validPaths);
          await actionPause(page, Math.max(3000, actionDelayMs), {
            speed,
            wander: wanderEnabled,
          });
        }

        if (shareGroups.length > 0) {
          if (checkSafeStop()) return abortAtSafePoint();
          selectedGroups = await selectShareGroups(
            page,
            shareGroups,
            speed,
            actionDelayMs,
            wanderEnabled
          );
        }

        if (dryRun) {
          const msg = `Đã điền thử nội dung, ${validPaths.length} ảnh và chọn ${selectedGroups.length} nhóm chia sẻ lên "${destination.name}" (chưa bấm Đăng).`;
          db.addLog('info', 'poster', msg);
          return { ok: true, dryRun: true, selectedGroups, message: msg };
        }

        const postBtn = page
          .locator(
            'div[role="button"][aria-label="Đăng"], div[role="button"][aria-label="Post"]'
          )
          .first();
        await postBtn.waitFor({ state: 'visible', timeout: 15000 });
        const isDisabled = await postBtn.getAttribute('aria-disabled');
        if (isDisabled === 'true') {
          throw new Error(
            'Nút Đăng đang bị vô hiệu hóa (có thể nội dung/ảnh chưa tải xong).'
          );
        }

        if (checkSafeStop()) return abortAtSafePoint();

        await actionPause(page, actionDelayMs, { speed, wander: wanderEnabled });
        await human.humanClick(page, postBtn, { speed });
        await page
          .waitForURL((u) => !u.toString().includes('/post/create'), {
            timeout: 30000,
          })
          .catch(() => {});
        await human.randomDelay(2500, 4000);
      } else {
        // Dialog-based fallback for Page without cross-share groups
        const composerTrigger = page
          .locator(
            [
              'div[role="button"]:has-text("Bạn đang nghĩ gì")',
              'div[role="button"]:has-text("What\'s on your mind")',
              'div[role="button"]:has-text("Tạo bài viết")',
              'div[role="button"]:has-text("Create post")',
              'div[role="button"]:has-text("Viết gì đó")',
              'div[role="button"]:has-text("Write something")',
            ].join(', ')
          )
          .first();

        await human.humanClick(page, composerTrigger, { speed });
        await human.randomDelay(1200, 2200);

        const dialog = page.locator('div[role="dialog"]').first();
        await dialog.waitFor({ state: 'visible', timeout: 15000 });

        const textbox = dialog
          .locator('div[role="textbox"][contenteditable="true"]')
          .first();
        await human.humanClick(page, textbox, { speed });
        await human.randomDelay(400, 900);

        if (textToPost && textToPost.trim()) {
          await human.humanType(page, textToPost, speed);
          await human.randomDelay(700, 1400);
        }

        if (validPaths.length > 0) {
          let fileInput = dialog
            .locator('input[type="file"][accept*="image"]')
            .first();
          if ((await fileInput.count()) === 0) {
            const photoBtn = dialog
              .locator(
                '[aria-label*="Ảnh/video"], [aria-label*="Photo/video"], div[role="button"]:has-text("Ảnh/video"), div[role="button"]:has-text("Photo/video")'
              )
              .first();
            if (await photoBtn.isVisible().catch(() => false)) {
              await human.humanClick(page, photoBtn, { speed });
              await human.randomDelay(800, 1500);
            }
            fileInput = dialog.locator('input[type="file"]').first();
          }

          await fileInput.setInputFiles(validPaths);
          await human.randomDelay(3000, 5000);
        }

        if (dryRun) {
          const msg = `Đã điền thử nội dung & ${validPaths.length} ảnh lên "${destination.name}" (chưa bấm Đăng).`;
          db.addLog('info', 'poster', msg);
          return { ok: true, dryRun: true, selectedGroups, message: msg };
        }

        const postBtn = dialog
          .locator(
            '[aria-label="Đăng"], [aria-label="Post"], div[role="button"]:text-is("Đăng"), div[role="button"]:text-is("Post")'
          )
          .first();

        await postBtn.waitFor({ state: 'visible', timeout: 15000 });
        const isDisabled = await postBtn.getAttribute('aria-disabled');
        if (isDisabled === 'true') {
          throw new Error(
            'Nút Đăng đang bị vô hiệu hóa (có thể nội dung/ảnh chưa tải xong).'
          );
        }

        await human.randomDelay(1500, 2200);
        await human.humanClick(page, postBtn, { speed });
        await dialog.waitFor({ state: 'detached', timeout: 30000 }).catch(() => {});
        await human.randomDelay(2000, 3500);
      }

      const finishedAt = new Date().toISOString();
      db.updateJob(job.id, {
        status: 'success',
        error_message: '',
        attempts: (job.attempts || 0) + 1,
        finished_at: finishedAt,
      });
      db.updateDestination(destination.id, { last_posted_at: finishedAt });
      db.updatePost(post.id, {
        status: 'posted',
        repost_count: (post.repost_count || 0) + 1,
        last_reposted_at: finishedAt,
      });

      db.addLog(
        'info',
        'poster',
        `Đăng thành công bài #${post.id} lên "${destination.name}"${
          selectedGroups.length > 0
            ? ` (chia sẻ chéo ${selectedGroups.length} nhóm)`
            : ''
        }.`
      );
      return { ok: true, status: 'success', selectedGroups };
    } catch (err) {
      if (!dryRun) {
        db.updateJob(job.id, {
          status: 'failed',
          error_message: err.message,
          attempts: (job.attempts || 0) + 1,
          finished_at: new Date().toISOString(),
        });
      }
      db.addLog(
        'error',
        'poster',
        `Lỗi đăng bài #${post.id} lên "${destination.name}": ${err.message}`
      );
      return { ok: false, status: 'failed', message: err.message };
    } finally {
      if (!keepOpen) {
        await browserManager.closeAccountBrowser(account.id);
      }
    }
  });
}

function isOnHomeFeedUrl(rawUrl) {
  try {
    const u = new URL(rawUrl || '');
    const host = u.hostname.toLowerCase();
    const p = u.pathname.replace(/\/+$/, '');
    return host.endsWith('facebook.com') && (p === '' || p === '/home.php');
  } catch {
    return false;
  }
}

async function ensureOnHomeFeed(page, { showCursor = true, headless = false } = {}) {
  const curUrl = page.url();
  if (isOnHomeFeedUrl(curUrl)) {
    if (!headless && showCursor) {
      await human.attachVisualCursor(page).catch(() => {});
    }
    return;
  }

  if (curUrl.includes('facebook.com')) {
    const clickedHome = await page
      .evaluate(() => {
        const link =
          document.querySelector('a[aria-label="Trang chủ"]') ||
          document.querySelector('a[aria-label="Home"]') ||
          document.querySelector('a[aria-label="Facebook"]');
        if (link) {
          link.click();
          return true;
        }
        return false;
      })
      .catch(() => false);
    if (clickedHome) {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 250));
        if (isOnHomeFeedUrl(page.url())) break;
      }
    }
  }

  if (!isOnHomeFeedUrl(page.url())) {
    await page
      .goto('https://www.facebook.com/', {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      })
      .catch(() => {});
  }

  if (!headless && showCursor) {
    await human.attachVisualCursor(page).catch(() => {});
  }
}

async function browseFeedDuringDelay(
  account,
  durationSec,
  {
    speed = 'normal',
    showCursor = true,
    wanderEnabled = true,
    isCancelled = null,
    onTick = null,
    bringToFront = false,
    logStart = true,
  } = {}
) {
  const totalSec = Math.max(1, Number(durationSec) || 10);
  return await browserManager.withAccountLock(account.id, async () => {
    const settings = db.getAllSettings();
    const headless = settings.headless === '1';
    const context = await browserManager.launchContextForAccount(account, {
      headless,
    });
    const page = await browserManager.getOrCreatePage(context);
    if (!headless && bringToFront) {
      await browserManager.bringPageToFront(page);
    }

    await ensureOnHomeFeed(page, { showCursor, headless });

    if (logStart) {
      db.addLog(
        'info',
        'poster',
        `Đang giữ Chrome mở và lướt News Feed tự nhiên trong ${totalSec}s...`
      );
    }

    const deadline = Date.now() + totalSec * 1000;
    while (Date.now() < deadline) {
      if (typeof isCancelled === 'function' && isCancelled()) break;
      const remMs = deadline - Date.now();
      const remSec = Math.max(0, Math.ceil(remMs / 1000));
      if (typeof onTick === 'function') onTick(remSec);

      if (remMs <= 2000) {
        const endAt = Date.now() + remMs;
        while (Date.now() < endAt) {
          if (typeof isCancelled === 'function' && isCancelled()) break;
          await new Promise((r) => setTimeout(r, Math.min(500, endAt - Date.now())));
        }
        break;
      }

      const curY = await page.evaluate(() => window.scrollY).catch(() => 0);
      const scrollUp = curY > 900 && Math.random() < 0.15;
      const delta = scrollUp
        ? -(120 + Math.floor(Math.random() * 120))
        : 260 + Math.floor(Math.random() * 380);
      await page
        .evaluate((dy) => window.scrollBy({ top: dy, behavior: 'smooth' }), delta)
        .catch(() => {});

      const stepMs = Math.min(
        remMs - 400,
        1800 + Math.floor(Math.random() * 1400)
      );
      if (stepMs > 300) {
        if (wanderEnabled) {
          await human.humanWander(page, stepMs, speed).catch(() => {});
        } else {
          const stepEnd = Date.now() + stepMs;
          while (Date.now() < stepEnd) {
            if (typeof isCancelled === 'function' && isCancelled()) break;
            await new Promise((r) =>
              setTimeout(r, Math.min(500, stepEnd - Date.now()))
            );
          }
        }
      }
    }
  });
}

async function browseFeedStep(
  account,
  {
    speed = 'normal',
    showCursor = true,
    wanderEnabled = true,
    isCancelled = null,
  } = {}
) {
  return await browserManager.withAccountLock(account.id, async () => {
    const settings = db.getAllSettings();
    const headless = settings.headless === '1';
    const context = await browserManager.launchContextForAccount(account, {
      headless,
    });
    const page = await browserManager.getOrCreatePage(context);

    await ensureOnHomeFeed(page, { showCursor, headless });
    if (typeof isCancelled === 'function' && isCancelled()) return;

    const curY = await page.evaluate(() => window.scrollY).catch(() => 0);
    const scrollUp = curY > 900 && Math.random() < 0.15;
    const delta = scrollUp
      ? -(120 + Math.floor(Math.random() * 100))
      : 240 + Math.floor(Math.random() * 280);
    await page
      .evaluate((dy) => window.scrollBy({ top: dy, behavior: 'smooth' }), delta)
      .catch(() => {});

    const stepMs = 1800 + Math.floor(Math.random() * 1400);
    if (wanderEnabled) {
      await human.humanWander(page, stepMs, speed).catch(() => {});
    } else {
      const stepEnd = Date.now() + stepMs;
      while (Date.now() < stepEnd) {
        if (typeof isCancelled === 'function' && isCancelled()) break;
        await new Promise((r) =>
          setTimeout(r, Math.min(500, stepEnd - Date.now()))
        );
      }
    }
  });
}

module.exports = {
  executePostJob,
  browseFeedDuringDelay,
  browseFeedStep,
  isOnHomeFeedUrl,
  stripGroupSearchSymbols,
  disableConflictingCtaTiles,
  selectShareGroups,
};
