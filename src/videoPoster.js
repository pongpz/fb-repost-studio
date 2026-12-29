const fs = require('fs');
const db = require('./db');
const browserManager = require('./browserManager');
const human = require('./human');
const rewriter = require('./rewriter');
const notifier = require('./notifier');

async function detectTikTokAuthState(page) {
  const url = page.url() || '';
  if (/tiktok\.com\/(login|signup)/i.test(url)) {
    return 'not_logged_in';
  }

  return await page
    .evaluate(() => {
      const captchaEl = document.querySelector(
        '#captcha-verify-image, iframe[src*="captcha"], [id*="captcha"], [class*="captcha_verify"]'
      );
      if (captchaEl) {
        const st = window.getComputedStyle(captchaEl);
        if (st.display !== 'none' && st.visibility !== 'hidden') {
          return 'captcha';
        }
      }
      const bodyText = (document.body?.innerText || '').trim();
      if (/kéo thanh trượt|drag the slider|verify to continue|xác minh để tiếp tục|puzzle/i.test(bodyText)) {
        return 'captcha';
      }
      const hasFileInput = Boolean(document.querySelector('input[type="file"]'));
      if (!hasFileInput) {
        const btns = Array.from(document.querySelectorAll('button, a[role="button"], div[role="button"]'));
        const hasLoginCta = btns.some((el) => {
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 20) return false;
          const t = (el.innerText || el.textContent || '').trim();
          return /^(?:Đăng nhập|Log in|Sign in)$/i.test(t);
        });
        if (hasLoginCta) return 'not_logged_in';
      }
      return 'logged_in';
    })
    .catch(() => 'logged_in');
}

async function openTikTokLogin(accountId) {
  const account = db.getAccountById(Number(accountId));
  if (!account) {
    throw new Error('Không tìm thấy tài khoản Chrome.');
  }
  return await browserManager.withAccountLock(account.id, async () => {
    const context = await browserManager.launchContextForAccount(account, { headless: false });
    const page = await browserManager.getOrCreatePage(context);
    await browserManager.bringPageToFront(page).catch(() => {});
    await page.goto('https://www.tiktok.com/tiktokstudio/upload?from=webapp', {
      waitUntil: 'domcontentloaded',
      timeout: 35000,
    });
    await human.randomDelay(1800, 2600);
    const authState = await detectTikTokAuthState(page);
    db.addLog(
      'info',
      'video',
      `Đã mở TikTok Studio trên Chrome "${account.name}" (trạng thái: ${authState}). Nếu chưa đăng nhập, hãy đăng nhập thủ công trên cửa sổ Chrome.`
    );
    return { ok: true, authState };
  });
}

async function findFileInputAcrossFrames(page) {
  const direct = page.locator('input[type="file"]').first();
  if ((await direct.count().catch(() => 0)) > 0) {
    return direct;
  }
  for (const frame of page.frames()) {
    const fInput = frame.locator('input[type="file"]').first();
    if ((await fInput.count().catch(() => 0)) > 0) {
      return fInput;
    }
  }
  return null;
}

async function publishToTikTok(
  page,
  {
    filePath,
    caption = '',
    speed = 'normal',
    dryRun = false,
    isCancelled = null,
    skipNavigate = false,
  } = {}
) {
  if (!skipNavigate) {
    await page.goto('https://www.tiktok.com/tiktokstudio/upload?from=webapp', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await human.randomDelay(2500, 3500);
  }

  const authState = await detectTikTokAuthState(page);
  if (authState !== 'logged_in') {
    const msg =
      authState === 'captcha'
        ? 'TikTok yêu cầu xác minh Captcha. Vui lòng hoàn tất thủ công trên cửa sổ Chrome.'
        : 'TikTok chưa đăng nhập trên profile Chrome này. Hãy bấm "Mở TikTok đăng nhập" rồi đăng nhập thủ công.';
    return { ok: false, status: 'paused_auth', authState, message: msg };
  }

  let fileInput = await findFileInputAcrossFrames(page);
  if (!fileInput) {
    await human.randomDelay(1500, 2500);
    fileInput = await findFileInputAcrossFrames(page);
  }
  if (!fileInput) {
    throw new Error('Không tìm thấy ô tải video lên TikTok Studio.');
  }

  await fileInput.setInputFiles(filePath);

  const editor = page
    .locator('.public-DraftEditor-content, div[contenteditable="true"], textarea')
    .first();
  const waitStart = Date.now();
  let editorReady = false;
  while (Date.now() - waitStart < 90000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const midAuth = await detectTikTokAuthState(page);
    if (midAuth !== 'logged_in') {
      return {
        ok: false,
        status: 'paused_auth',
        authState: midAuth,
        message: 'TikTok yêu cầu đăng nhập/xác minh trong lúc tải video.',
      };
    }
    if (await editor.isVisible().catch(() => false)) {
      editorReady = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!editorReady) {
    throw new Error('Quá thời gian chờ khung nhập mô tả video trên TikTok.');
  }

  if (caption && caption.trim()) {
    await human.humanClick(page, editor, { speed });
    const selectAllKey = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
    await page.keyboard.press(selectAllKey).catch(() => {});
    await page.keyboard.press('Backspace').catch(() => {});
    await human.randomDelay(250, 500);
    await human.humanType(page, caption, speed);
    await human.randomDelay(600, 1200);
  }

  if (dryRun) {
    return { ok: true, dryRun: true, message: 'Đã điền thử TikTok (chưa bấm Đăng).' };
  }

  const prePostAuth = await detectTikTokAuthState(page);
  if (prePostAuth !== 'logged_in') {
    return {
      ok: false,
      status: 'paused_auth',
      authState: prePostAuth,
      message: 'TikTok yêu cầu xác minh trước khi bấm Đăng.',
    };
  }

  const postBtn = page
    .locator(
      'button[data-e2e="post_video_button"], button:text-is("Đăng"), button:text-is("Post"), div[role="button"]:text-is("Đăng"), div[role="button"]:text-is("Post")'
    )
    .first();
  await postBtn.waitFor({ state: 'visible', timeout: 30000 });

  const enableStart = Date.now();
  while (Date.now() - enableStart < 60000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const disabled = await postBtn
      .evaluate((el) => Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true')
      .catch(() => true);
    if (!disabled) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  await postBtn.scrollIntoViewIfNeeded().catch(() => {});
  await human.randomDelay(600, 1100);
  await human.humanClick(page, postBtn, { speed });
  await human.randomDelay(1500, 2500);

  const confirmBtn = page
    .locator(
      'div[role="dialog"] button:text-is("Đăng ngay"), div[role="dialog"] button:text-is("Post now"), div[role="dialog"] button:text-is("Tiếp tục"), div[role="dialog"] button:text-is("Continue")'
    )
    .first();
  if (await confirmBtn.isVisible().catch(() => false)) {
    await human.humanClick(page, confirmBtn, { speed });
    await human.randomDelay(1200, 2000);
  }

  const postClickAuth = await detectTikTokAuthState(page);
  if (postClickAuth === 'captcha') {
    return {
      ok: false,
      status: 'paused_auth',
      authState: 'captcha',
      message: 'TikTok hiện Captcha sau khi bấm Đăng. Vui lòng xử lý trên Chrome.',
    };
  }

  const doneStart = Date.now();
  while (Date.now() - doneStart < 35000) {
    const curUrl = page.url() || '';
    if (/tiktokstudio\/content/i.test(curUrl)) {
      return { ok: true, message: 'Đã đăng video lên TikTok thành công.' };
    }
    const hasSuccessText = await page
      .evaluate(() =>
        /đã tải video của bạn lên|your video has been uploaded|quản lý bài đăng|manage your posts/i.test(
          document.body?.innerText || ''
        )
      )
      .catch(() => false);
    if (hasSuccessText) {
      return { ok: true, message: 'Đã đăng video lên TikTok thành công.' };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  return { ok: true, message: 'Đã bấm Đăng trên TikTok (đang xử lý).' };
}

async function publishToFacebookReels(
  page,
  {
    filePath,
    caption = '',
    targetUrl = '',
    isPage = false,
    speed = 'normal',
    dryRun = false,
    isCancelled = null,
    skipNavigate = false,
  } = {}
) {
  if (!skipNavigate) {
    if (isPage && targetUrl) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 35000 });
      await human.randomDelay(2000, 3000);
      const fbAuth = await browserManager.detectAuthState(page);
      if (fbAuth !== 'logged_in') {
        return {
          ok: false,
          status: 'paused_auth',
          message: `Facebook gặp ${fbAuth}. Vui lòng kiểm tra trên Chrome.`,
        };
      }
      const switchBtn = page
        .locator(
          'div[role="button"]:has-text("Chuyển ngay"), div[role="button"]:has-text("Chuyển"), div[role="button"]:has-text("Switch Now"), div[role="button"]:has-text("Switch")'
        )
        .first();
      if (await switchBtn.isVisible().catch(() => false)) {
        await human.humanClick(page, switchBtn, { speed });
        await human.randomDelay(2500, 3800);
      }
    }

    await page.goto('https://www.facebook.com/reels/create', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await human.randomDelay(2200, 3200);
    const fbAuth = await browserManager.detectAuthState(page);
    if (fbAuth !== 'logged_in') {
      return {
        ok: false,
        status: 'paused_auth',
        message: `Facebook gặp ${fbAuth}. Vui lòng kiểm tra trên Chrome.`,
      };
    }
  }

  const fileInput = page
    .locator('input[type="file"][accept*="video"], input[type="file"]')
    .first();
  await fileInput.waitFor({ state: 'attached', timeout: 15000 });
  await fileInput.setInputFiles(filePath);

  const nextSelector =
    'div[role="button"][aria-label="Tiếp"], div[role="button"][aria-label="Next"], div[role="button"]:text-is("Tiếp"), div[role="button"]:text-is("Next")';
  const captionSelector = 'div[role="textbox"][contenteditable="true"], textarea';

  const waitStart = Date.now();
  while (Date.now() - waitStart < 60000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const nextVisible = await page.locator(nextSelector).first().isVisible().catch(() => false);
    const capVisible = await page.locator(captionSelector).first().isVisible().catch(() => false);
    if (nextVisible || capVisible) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  for (let step = 0; step < 3; step++) {
    const capVisible = await page.locator(captionSelector).first().isVisible().catch(() => false);
    if (capVisible) break;
    const nextBtn = page.locator(nextSelector).first();
    if (!(await nextBtn.isVisible().catch(() => false))) break;
    const disabled = await nextBtn
      .evaluate((el) => el.getAttribute('aria-disabled') === 'true')
      .catch(() => false);
    if (disabled) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    await human.humanClick(page, nextBtn, { speed });
    await human.randomDelay(1400, 2200);
  }

  const editor = page.locator(captionSelector).first();
  if (await editor.isVisible().catch(() => false)) {
    if (caption && caption.trim()) {
      await human.humanClick(page, editor, { speed });
      await human.randomDelay(300, 600);
      await human.humanType(page, caption, speed);
      await human.randomDelay(600, 1200);
    }
  }

  if (dryRun) {
    return { ok: true, dryRun: true, message: 'Đã điền thử Facebook Reels (chưa bấm Đăng).' };
  }

  const publishBtn = page
    .locator(
      'div[role="button"][aria-label="Đăng"], div[role="button"][aria-label="Publish"], div[role="button"][aria-label="Chia sẻ"], div[role="button"][aria-label="Share"], div[role="button"]:text-is("Đăng"), div[role="button"]:text-is("Publish")'
    )
    .first();
  await publishBtn.waitFor({ state: 'visible', timeout: 20000 });
  const isDisabled = await publishBtn.getAttribute('aria-disabled');
  if (isDisabled === 'true') {
    throw new Error('Nút Đăng Reels đang bị vô hiệu hóa (video chưa xử lý xong).');
  }

  await human.randomDelay(900, 1600);
  await human.humanClick(page, publishBtn, { speed });
  await page
    .waitForURL((u) => !u.toString().includes('/reels/create'), { timeout: 45000 })
    .catch(() => {});
  await human.randomDelay(2000, 3000);

  return { ok: true, message: 'Đã đăng Facebook Reels thành công.' };
}

async function executeVideoItem(
  videoId,
  { dryRun = false, isCancelled = null, onProgress = null } = {}
) {
  const item = db.getVideoItemById(videoId);
  if (!item) {
    throw new Error(`Không tìm thấy video #${videoId}`);
  }
  const account = db.getAccountById(item.account_id);
  if (!account) {
    throw new Error(`Không tìm thấy tài khoản Chrome #${item.account_id}`);
  }
  if (!fs.existsSync(item.file_path)) {
    db.updateVideoItem(item.id, {
      status: 'failed',
      error_message: `Không tìm thấy file video: ${item.file_path}`,
    });
    return { ok: false, status: 'failed', message: `Không tìm thấy file video: ${item.file_path}` };
  }

  const settings = db.getAllSettings();
  const speed = settings.mouse_speed || 'normal';
  const safeCaption = rewriter.sanitizeForeignPhones(item.caption || '', settings).text;

  return await browserManager.withAccountLock(account.id, async () => {
    let hitAuthPause = false;
    try {
      const context = await browserManager.launchContextForAccount(account, { headless: false });
      const page = await browserManager.getOrCreatePage(context);
      await browserManager.bringPageToFront(page).catch(() => {});

      let fbProfileStatus = item.fb_profile_status || 'pending';
      let tiktokStatus = item.tiktok_status || 'pending';
      const pagesStatus = { ...(item.fb_pages_status || {}) };
      const errors = [];

      // 1. Facebook Reels — Trang cá nhân (chạy trước khi chuyển sang Fanpage)
      if (item.post_fb_profile && fbProfileStatus !== 'success') {
        if (onProgress) onProgress(`🎬 Video #${item.id}: Đang đăng FB Reels (Trang cá nhân)...`);
        try {
          const res = await publishToFacebookReels(page, {
            filePath: item.file_path,
            caption: safeCaption,
            isPage: false,
            speed,
            dryRun,
            isCancelled,
          });
          if (res.status === 'paused_auth') {
            hitAuthPause = true;
            fbProfileStatus = 'paused_auth';
            errors.push(res.message);
          } else if (res.ok) {
            if (!dryRun) fbProfileStatus = 'success';
          }
        } catch (err) {
          fbProfileStatus = 'failed';
          errors.push(`FB Cá nhân: ${err.message}`);
        }
        if (!dryRun) {
          db.updateVideoItem(item.id, { fb_profile_status: fbProfileStatus });
        }
      }

      // 2. Facebook Reels — Fanpage(s)
      if (!hitAuthPause && Array.isArray(item.fb_page_urls) && item.fb_page_urls.length > 0) {
        for (const pageUrl of item.fb_page_urls) {
          if (pagesStatus[pageUrl] === 'success') continue;
          if (onProgress) onProgress(`🎬 Video #${item.id}: Đang đăng FB Reels (Fanpage)...`);
          try {
            const res = await publishToFacebookReels(page, {
              filePath: item.file_path,
              caption: safeCaption,
              targetUrl: pageUrl,
              isPage: true,
              speed,
              dryRun,
              isCancelled,
            });
            if (res.status === 'paused_auth') {
              hitAuthPause = true;
              pagesStatus[pageUrl] = 'paused_auth';
              errors.push(res.message);
              break;
            } else if (res.ok && !dryRun) {
              pagesStatus[pageUrl] = 'success';
            }
          } catch (err) {
            pagesStatus[pageUrl] = 'failed';
            errors.push(`Fanpage: ${err.message}`);
          }
          if (!dryRun) {
            db.updateVideoItem(item.id, { fb_pages_status: pagesStatus });
          }
        }
      }

      // 3. TikTok
      if (!hitAuthPause && item.post_tiktok && tiktokStatus !== 'success') {
        if (onProgress) onProgress(`🎬 Video #${item.id}: Đang đăng lên TikTok...`);
        try {
          const res = await publishToTikTok(page, {
            filePath: item.file_path,
            caption: safeCaption,
            speed,
            dryRun,
            isCancelled,
          });
          if (res.status === 'paused_auth') {
            hitAuthPause = true;
            tiktokStatus = 'paused_auth';
            errors.push(res.message);
          } else if (res.ok && !dryRun) {
            tiktokStatus = 'success';
          }
        } catch (err) {
          tiktokStatus = 'failed';
          errors.push(`TikTok: ${err.message}`);
        }
        if (!dryRun) {
          db.updateVideoItem(item.id, { tiktok_status: tiktokStatus });
        }
      }

      if (dryRun) {
        return { ok: true, dryRun: true, message: `Đã điền thử Video #${item.id}.` };
      }

      const targetsDone = [];
      if (item.post_fb_profile) targetsDone.push(fbProfileStatus);
      for (const pageUrl of item.fb_page_urls || []) {
        targetsDone.push(pagesStatus[pageUrl] || 'pending');
      }
      if (item.post_tiktok) targetsDone.push(tiktokStatus);

      const allSuccess = targetsDone.length > 0 && targetsDone.every((s) => s === 'success');
      const anySuccess = targetsDone.some((s) => s === 'success');
      const finalStatus = hitAuthPause
        ? 'paused_auth'
        : allSuccess
        ? 'posted'
        : anySuccess
        ? 'partial'
        : 'failed';

      db.updateVideoItem(item.id, {
        status: finalStatus,
        tiktok_status: tiktokStatus,
        fb_profile_status: fbProfileStatus,
        fb_pages_status: pagesStatus,
        error_message: errors.join(' | '),
        posted_at: allSuccess ? new Date().toISOString() : item.posted_at || '',
      });

      if (hitAuthPause) {
        notifier.notifyWindows({
          title: 'FB Repost Studio — Cần xử lý đăng nhập / Captcha',
          message: errors[0] || 'Vui lòng kiểm tra cửa sổ Chrome.',
          level: 'warn',
        });
        return { ok: false, pausedAuth: true, status: 'paused_auth', message: errors[0] };
      }

      if (allSuccess) {
        db.addLog('info', 'video', `🎬 Đã đăng thành công Video #${item.id} (${item.file_name}).`);
        notifier.notifyWindows({
          title: 'FB Repost Studio — Đăng Video thành công',
          message: `Video #${item.id} (${item.file_name}) đã đăng xong.`,
          level: 'info',
        });
        return { ok: true, status: 'posted' };
      }

      db.addLog('error', 'video', `🎬 Video #${item.id} lỗi: ${errors.join(' | ')}`);
      return { ok: false, status: finalStatus, message: errors.join(' | ') };
    } finally {
      if (!dryRun && !hitAuthPause) {
        await browserManager.closeAccountBrowser(account.id).catch(() => {});
      }
    }
  });
}

module.exports = {
  detectTikTokAuthState,
  openTikTokLogin,
  publishToTikTok,
  publishToFacebookReels,
  executeVideoItem,
};
