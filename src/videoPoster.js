const fs = require('fs');
const db = require('./db');
const browserManager = require('./browserManager');
const human = require('./human');
const rewriter = require('./rewriter');
const notifier = require('./notifier');
const videoVariant = require('./videoVariant');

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

async function applyTikTokCover(page, thumbnailPath, speed = 'normal') {
  if (!thumbnailPath || !fs.existsSync(thumbnailPath)) return;
  try {
    const editBtn = page
      .locator(
        '[data-e2e="edit_cover_button"], button:has-text("Chỉnh sửa ảnh bìa"), button:has-text("Edit cover"), div[role="button"]:has-text("Chỉnh sửa ảnh bìa"), div[role="button"]:has-text("Edit cover")'
      )
      .first();
    if (!(await editBtn.isVisible().catch(() => false))) {
      db.addLog('warn', 'video', 'TikTok: Không thấy nút "Chỉnh sửa ảnh bìa", bỏ qua gắn thumbnail.');
      return;
    }
    await human.humanClick(page, editBtn, { speed });
    await human.randomDelay(900, 1400);

    const uploadTab = page
      .locator(
        'button:has-text("Tải ảnh bìa lên"), button:has-text("Upload cover"), div[role="tab"]:has-text("Tải ảnh bìa lên"), div[role="tab"]:has-text("Upload cover")'
      )
      .first();
    if (await uploadTab.isVisible().catch(() => false)) {
      await human.humanClick(page, uploadTab, { speed });
      await human.randomDelay(600, 1000);
    }

    const imgInput = page.locator('input[type="file"][accept*="image"]').first();
    if ((await imgInput.count().catch(() => 0)) > 0) {
      await imgInput.setInputFiles(thumbnailPath);
      await human.randomDelay(1400, 2000);
      const confirmBtn = page
        .locator(
          'div[role="dialog"] button:has-text("Xác nhận"), div[role="dialog"] button:has-text("Confirm"), div[role="dialog"] button:has-text("Lưu"), div[role="dialog"] button:has-text("Save")'
        )
        .first();
      if (await confirmBtn.isVisible().catch(() => false)) {
        await human.humanClick(page, confirmBtn, { speed });
        await human.randomDelay(800, 1200);
      }
      db.addLog('info', 'video', 'TikTok: Đã gắn ảnh bìa (Cover) thành công.');
    }
  } catch (err) {
    db.addLog('warn', 'video', `TikTok: Không gắn được ảnh bìa (${err.message}), tiếp tục đăng video.`);
  }
}

async function applyFacebookReelsThumbnail(page, thumbnailPath, speed = 'normal') {
  if (!thumbnailPath || !fs.existsSync(thumbnailPath)) return;
  try {
    const editBtn = page
      .locator(
        'div[role="button"]:has-text("Chỉnh sửa ảnh bìa"), div[role="button"]:has-text("Edit thumbnail"), div[role="button"]:has-text("Thay đổi ảnh bìa"), div[role="button"]:has-text("Change thumbnail")'
      )
      .first();
    if (!(await editBtn.isVisible().catch(() => false))) {
      db.addLog('warn', 'video', 'FB Reels: Không thấy nút "Chỉnh sửa ảnh bìa", bỏ qua gắn thumbnail.');
      return;
    }
    await human.humanClick(page, editBtn, { speed });
    await human.randomDelay(900, 1400);

    const uploadTab = page
      .locator(
        'div[role="button"]:has-text("Tải ảnh lên"), div[role="button"]:has-text("Upload image"), span:text-is("Tải ảnh lên"), span:text-is("Upload image")'
      )
      .first();
    if (await uploadTab.isVisible().catch(() => false)) {
      await human.humanClick(page, uploadTab, { speed });
      await human.randomDelay(600, 1000);
    }

    const imgInput = page.locator('input[type="file"][accept*="image"]').first();
    if ((await imgInput.count().catch(() => 0)) > 0) {
      await imgInput.setInputFiles(thumbnailPath);
      await human.randomDelay(1400, 2000);
      const saveBtn = page
        .locator(
          'div[role="dialog"] div[role="button"]:has-text("Lưu"), div[role="dialog"] div[role="button"]:has-text("Save")'
        )
        .first();
      if (await saveBtn.isVisible().catch(() => false)) {
        await human.humanClick(page, saveBtn, { speed });
        await human.randomDelay(800, 1200);
      }
      db.addLog('info', 'video', 'FB Reels: Đã gắn ảnh bìa thành công.');
    }
  } catch (err) {
    db.addLog('warn', 'video', `FB Reels: Không gắn được ảnh bìa (${err.message}), tiếp tục đăng video.`);
  }
}

async function applyYouTubeThumbnail(page, thumbnailPath) {
  if (!thumbnailPath || !fs.existsSync(thumbnailPath)) return;
  try {
    const thumbInput = page
      .locator(
        'input#file-loader[type="file"], ytcp-video-thumbnail-with-info input[type="file"], input[type="file"][accept*="image"]'
      )
      .first();
    if ((await thumbInput.count().catch(() => 0)) === 0) {
      db.addLog('info', 'video', 'YouTube Studio: Không hiển thị ô tải thumbnail (bình thường với Shorts dọc trên Web).');
      return;
    }
    const disabled = await thumbInput.evaluate((el) => Boolean(el.disabled)).catch(() => false);
    if (disabled) {
      db.addLog('info', 'video', 'YouTube Studio: Ô tải thumbnail đang khóa (Shorts dọc), bỏ qua.');
      return;
    }
    await thumbInput.setInputFiles(thumbnailPath);
    await human.randomDelay(1000, 1600);
    db.addLog('info', 'video', 'YouTube Studio: Đã tải ảnh thumbnail lên.');
  } catch (err) {
    db.addLog('warn', 'video', `YouTube Studio: Không gắn được thumbnail (${err.message}), tiếp tục đăng video.`);
  }
}

async function publishToTikTok(
  page,
  {
    filePath,
    caption = '',
    thumbnailPath = '',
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

  if (thumbnailPath) {
    await applyTikTokCover(page, thumbnailPath, speed);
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
  await human.randomDelay(1200, 1800);

  const confirmBtnLocator = page
    .locator(
      [
        'button:text-is("Đăng ngay")',
        'button:text-is("Post now")',
        'div[role="button"]:text-is("Đăng ngay")',
        'div[role="button"]:text-is("Post now")',
        '[role="dialog"] button:text-is("Tiếp tục")',
        '[role="dialog"] button:text-is("Continue")',
        '[class*="Modal"] button:has-text("Đăng ngay")',
        '[class*="Modal"] button:has-text("Post now")',
        '[class*="modal"] button:has-text("Đăng ngay")',
        '[class*="modal"] button:has-text("Post now")',
        'div:has(> button:text-is("Hủy")) button:text-is("Đăng ngay")',
      ].join(', ')
    )
    .locator('visible=true')
    .last();

  const doneStart = Date.now();
  while (Date.now() - doneStart < 45000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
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

    if (await confirmBtnLocator.isVisible().catch(() => false)) {
      await confirmBtnLocator.scrollIntoViewIfNeeded().catch(() => {});
      await human.humanClick(page, confirmBtnLocator, { speed }).catch(async () => {
        await confirmBtnLocator.evaluate((el) => el.click()).catch(() => {});
      });
      db.addLog('info', 'video', 'TikTok: Đã tự bấm xác nhận "Đăng ngay" trên hộp thoại kiểm tra bản quyền.');
      await human.randomDelay(1600, 2400);
      continue;
    }

    const curUrl = page.url() || '';
    if (/tiktokstudio\/(content|manage)/i.test(curUrl)) {
      return { ok: true, message: 'Đã đăng video lên TikTok thành công.' };
    }
    const hasSuccessText = await page
      .evaluate(() =>
        /đã tải video của bạn lên|video của bạn đang được tải lên|your video has been uploaded|your video is being uploaded|quản lý bài đăng|manage your posts/i.test(
          document.body?.innerText || ''
        )
      )
      .catch(() => false);
    if (hasSuccessText && !(await confirmBtnLocator.isVisible().catch(() => false))) {
      return { ok: true, message: 'Đã đăng video lên TikTok thành công.' };
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (await confirmBtnLocator.isVisible().catch(() => false)) {
    throw new Error('TikTok vẫn đang hiển thị hộp thoại "Tiếp tục đăng?", chưa bấm được "Đăng ngay".');
  }
  const stillOnUpload = /tiktokstudio\/upload/i.test(page.url() || '');
  const postStillVisible = await postBtn.isVisible().catch(() => false);
  if (stillOnUpload && postStillVisible) {
    throw new Error('TikTok chưa hoàn tất đăng (vẫn còn ở trang tải lên).');
  }

  return { ok: true, message: 'Đã bấm Đăng trên TikTok (đang xử lý).' };
}

async function ensurePersonalProfileIdentity(page, speed = 'normal') {
  try {
    await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await human.randomDelay(1600, 2200);
    const fbAuth = await browserManager.detectAuthState(page);
    if (fbAuth !== 'logged_in') return fbAuth;

    const actingAsPage = await page
      .evaluate(() => {
        if (document.querySelector('a[href*="/professional_dashboard"]')) return true;
        const txt = document.body?.innerText || '';
        return /Bảng điều khiển chuyên nghiệp|Professional dashboard|Bạn đang tương tác với tư cách|You're interacting as/i.test(
          txt
        );
      })
      .catch(() => false);
    if (!actingAsPage) return 'logged_in';

    const profileBtn = page
      .locator(
        'div[role="button"][aria-label="Tài khoản của bạn"], div[role="button"][aria-label="Your profile"], svg[aria-label="Tài khoản của bạn"], svg[aria-label="Your profile"]'
      )
      .first();
    if (await profileBtn.isVisible().catch(() => false)) {
      await human.humanClick(page, profileBtn, { speed });
      await human.randomDelay(900, 1400);
      const switchBtn = page
        .locator('[aria-label*="Chuyển sang"], [aria-label*="Switch to"]')
        .first();
      if (await switchBtn.isVisible().catch(() => false)) {
        await human.humanClick(page, switchBtn, { speed });
        await human.randomDelay(2200, 3200);
        db.addLog('info', 'video', 'FB Reels: Đã chuyển về tư cách Trang cá nhân.');
      }
    }
    return 'logged_in';
  } catch {
    return 'logged_in';
  }
}

async function publishToFacebookReels(
  page,
  {
    filePath,
    caption = '',
    thumbnailPath = '',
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
          'div[role="button"]:has-text("Chuyển ngay"), div[role="button"]:has-text("Chuyển sang Trang"), div[role="button"]:has-text("Chuyển"), div[role="button"]:has-text("Switch Now"), div[role="button"]:has-text("Switch into Page"), div[role="button"]:has-text("Switch")'
        )
        .first();
      if (await switchBtn.isVisible().catch(() => false)) {
        await human.humanClick(page, switchBtn, { speed });
        await human.randomDelay(2500, 3800);
        db.addLog('info', 'video', `FB Reels: Đã chuyển sang tư cách Fanpage (${targetUrl}).`);
      } else {
        db.addLog('info', 'video', `FB Reels: Đang ở tư cách Fanpage (${targetUrl}).`);
      }
    } else if (!isPage) {
      const pAuth = await ensurePersonalProfileIdentity(page, speed);
      if (pAuth !== 'logged_in') {
        return {
          ok: false,
          status: 'paused_auth',
          message: `Facebook gặp ${pAuth}. Vui lòng kiểm tra trên Chrome.`,
        };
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
  const publishSelector = [
    'div[role="button"][aria-label="Đăng"]',
    'div[role="button"][aria-label="Publish"]',
    'div[role="button"][aria-label="Post"]',
    'div[role="button"][aria-label="Chia sẻ"]',
    'div[role="button"][aria-label="Share"]',
    'div[role="button"][aria-label="Đăng thước phim"]',
    'div[role="button"][aria-label="Đăng lên thước phim"]',
    'div[role="button"][aria-label="Chia sẻ lên thước phim"]',
    'div[role="button"][aria-label="Share to Reels"]',
    'div[role="button"]:text-is("Đăng")',
    'div[role="button"]:text-is("Publish")',
    'div[role="button"]:text-is("Post")',
    'div[role="button"]:text-is("Đăng thước phim")',
    'div[role="button"]:text-is("Chia sẻ lên thước phim")',
    'div[role="button"]:text-is("Share to Reels")',
  ].join(', ');
  const captionSelector =
    'div[role="textbox"][contenteditable="true"]:not([aria-label*="Nhắn tin"]):not([aria-label*="Message"]), textarea';

  const wizardStart = Date.now();
  let nextClicks = 0;
  while (Date.now() - wizardStart < 90000 && nextClicks < 4) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const pubVisible = await page.locator(publishSelector).locator('visible=true').last().isVisible().catch(() => false);
    if (pubVisible) break;

    const nextBtn = page.locator(nextSelector).locator('visible=true').first();
    if (await nextBtn.isVisible().catch(() => false)) {
      const disabled = await nextBtn
        .evaluate((el) => el.getAttribute('aria-disabled') === 'true' || Boolean(el.disabled))
        .catch(() => false);
      if (disabled) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      await nextBtn.scrollIntoViewIfNeeded().catch(() => {});
      await human.humanClick(page, nextBtn, { speed });
      nextClicks++;
      await human.randomDelay(1800, 2600);
      continue;
    }

    await new Promise((r) => setTimeout(r, 1000));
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

  if (thumbnailPath) {
    await applyFacebookReelsThumbnail(page, thumbnailPath, speed);
  }

  if (dryRun) {
    return { ok: true, dryRun: true, message: 'Đã điền thử Facebook Reels (chưa bấm Đăng).' };
  }

  const publishBtn = page.locator(publishSelector).last();
  await publishBtn.waitFor({ state: 'visible', timeout: 25000 });
  const pubWait = Date.now();
  while (Date.now() - pubWait < 60000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const isDisabled = await publishBtn
      .evaluate((el) => el.getAttribute('aria-disabled') === 'true' || Boolean(el.disabled))
      .catch(() => false);
    if (!isDisabled) break;
    await new Promise((r) => setTimeout(r, 1500));
  }

  await publishBtn.scrollIntoViewIfNeeded().catch(() => {});
  await human.randomDelay(900, 1600);
  await human.humanClick(page, publishBtn, { speed });
  await page
    .waitForURL((u) => !u.toString().includes('/reels/create'), { timeout: 45000 })
    .catch(() => {});
  await human.randomDelay(2000, 3000);

  return { ok: true, message: 'Đã đăng Facebook Reels thành công.' };
}

function buildYouTubeMeta(caption = '', fallbackTitle = '') {
  const raw = String(caption || '').trim();
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  let titleBase = lines[0] || String(fallbackTitle || '').trim() || 'Video Bất Động Sản';
  if (!/#shorts\b/i.test(titleBase)) {
    if (titleBase.length > 92) {
      titleBase = titleBase.slice(0, 92).trimEnd();
    }
    titleBase = `${titleBase} #Shorts`;
  } else if (titleBase.length > 100) {
    titleBase = titleBase.slice(0, 100).trimEnd();
  }

  let description = raw || titleBase;
  if (!/#shorts\b/i.test(description)) {
    description = `${description}\n\n#Shorts`;
  }
  if (description.length > 4900) {
    description = description.slice(0, 4900);
  }
  return { title: titleBase, description };
}

async function detectYouTubeAuthState(page) {
  const url = page.url() || '';
  if (/accounts\.google\.com|\/signin|ServiceLogin/i.test(url)) {
    return 'not_logged_in';
  }
  return await page
    .evaluate(() => {
      const captchaEl = document.querySelector(
        'iframe[src*="recaptcha"], #captchaimg, [id*="captcha"]'
      );
      if (captchaEl) {
        const st = window.getComputedStyle(captchaEl);
        if (st.display !== 'none' && st.visibility !== 'hidden') {
          return 'captcha';
        }
      }
      const bodyText = (document.body?.innerText || '').trim();
      if (/verify it.?s you|xác minh danh tính|enter the characters|nhập các ký tự/i.test(bodyText)) {
        return 'captcha';
      }
      if (document.querySelector('#create-channel-button')) {
        return 'no_channel';
      }
      return 'logged_in';
    })
    .catch(() => 'logged_in');
}

async function openYouTubeLogin(accountId) {
  const account = db.getAccountById(Number(accountId));
  if (!account) {
    throw new Error('Không tìm thấy tài khoản Chrome.');
  }
  return await browserManager.withAccountLock(account.id, async () => {
    const context = await browserManager.launchContextForAccount(account, { headless: false });
    const page = await browserManager.getOrCreatePage(context);
    await browserManager.bringPageToFront(page).catch(() => {});
    await page.goto('https://studio.youtube.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 35000,
    });
    await human.randomDelay(2000, 3000);
    const authState = await detectYouTubeAuthState(page);
    db.addLog(
      'info',
      'video',
      `Đã mở YouTube Studio trên Chrome "${account.name}" (trạng thái: ${authState}). Nếu chưa đăng nhập, hãy đăng nhập thủ công trên cửa sổ Chrome.`
    );
    return { ok: true, authState };
  });
}

async function publishToYouTube(
  page,
  {
    filePath,
    caption = '',
    title = '',
    thumbnailPath = '',
    visibility = 'PUBLIC',
    speed = 'normal',
    dryRun = false,
    isCancelled = null,
    skipNavigate = false,
  } = {}
) {
  if (!skipNavigate) {
    await page.goto('https://studio.youtube.com/', {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    await human.randomDelay(2500, 3500);
    const authState = await detectYouTubeAuthState(page);
    if (authState !== 'logged_in') {
      const msg =
        authState === 'no_channel'
          ? 'Tài khoản Google này chưa tạo kênh YouTube. Vui lòng bấm "Tạo kênh" trên Chrome.'
          : authState === 'captcha'
          ? 'Google/YouTube yêu cầu xác minh danh tính. Vui lòng xử lý thủ công trên Chrome.'
          : 'YouTube Studio chưa đăng nhập trên Chrome này. Hãy bấm "Mở YouTube đăng nhập" rồi đăng nhập thủ công.';
      return { ok: false, status: 'paused_auth', authState, message: msg };
    }

    const uploadIcon = page
      .locator(
        '#upload-icon, ytcp-icon-button#upload-icon, button[aria-label="Tải video lên"], button[aria-label="Upload videos"]'
      )
      .first();
    if (await uploadIcon.isVisible().catch(() => false)) {
      await human.humanClick(page, uploadIcon, { speed });
      await human.randomDelay(1000, 1800);
    } else {
      const createBtn = page.locator('#create-icon, ytcp-button#create-icon').first();
      if (await createBtn.isVisible().catch(() => false)) {
        await human.humanClick(page, createBtn, { speed });
        await human.randomDelay(600, 1000);
        const uploadItem = page
          .locator(
            'tp-yt-paper-item:has-text("Tải video lên"), tp-yt-paper-item:has-text("Upload videos"), #text-item-0'
          )
          .first();
        await uploadItem.waitFor({ state: 'visible', timeout: 8000 });
        await human.humanClick(page, uploadItem, { speed });
        await human.randomDelay(1000, 1800);
      }
    }
  }

  const fileInput = page
    .locator('input[type="file"][name="Filedata"], input[type="file"]')
    .first();
  await fileInput.waitFor({ state: 'attached', timeout: 15000 });
  await fileInput.setInputFiles(filePath);

  const titleBox = page
    .locator(
      '#title-textarea #textbox, ytcp-social-suggestions-textbox#title-textarea #textbox, div#textbox[contenteditable="true"]'
    )
    .first();

  const waitStart = Date.now();
  let ready = false;
  while (Date.now() - waitStart < 60000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const midAuth = await detectYouTubeAuthState(page);
    if (midAuth !== 'logged_in') {
      return {
        ok: false,
        status: 'paused_auth',
        authState: midAuth,
        message: 'YouTube yêu cầu xác minh trong lúc tải video.',
      };
    }
    if (await titleBox.isVisible().catch(() => false)) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) {
    throw new Error('Quá thời gian chờ khung nhập Tiêu đề trên YouTube Studio.');
  }

  const meta = buildYouTubeMeta(caption, title);
  const selectAllKey = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';

  await human.humanClick(page, titleBox, { speed });
  await page.keyboard.press(selectAllKey).catch(() => {});
  await page.keyboard.press('Backspace').catch(() => {});
  await human.randomDelay(200, 400);
  await human.humanType(page, meta.title, speed);
  await human.randomDelay(400, 800);

  const descBox = page
    .locator(
      '#description-textarea #textbox, ytcp-social-suggestions-textbox#description-textarea #textbox'
    )
    .first();
  const effectiveDescBox = (await descBox.isVisible().catch(() => false))
    ? descBox
    : page.locator('div#textbox[contenteditable="true"]').nth(1);
  if (await effectiveDescBox.isVisible().catch(() => false)) {
    await human.humanClick(page, effectiveDescBox, { speed });
    await page.keyboard.press(selectAllKey).catch(() => {});
    await page.keyboard.press('Backspace').catch(() => {});
    await human.randomDelay(200, 400);
    await human.humanType(page, meta.description, speed);
    await human.randomDelay(400, 800);
  }

  if (thumbnailPath) {
    await applyYouTubeThumbnail(page, thumbnailPath);
  }

  const notKidsRadio = page
    .locator(
      'tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"], tp-yt-paper-radio-button[name="NOT_MADE_FOR_KIDS"], tp-yt-paper-radio-button:has-text("Không, đây không phải"), tp-yt-paper-radio-button:has-text("No, it\'s not made for kids")'
    )
    .first();
  if (await notKidsRadio.isVisible().catch(() => false)) {
    await notKidsRadio.scrollIntoViewIfNeeded().catch(() => {});
    await human.humanClick(page, notKidsRadio, { speed });
    await human.randomDelay(400, 700);
  }

  const targetVisName = visibility === 'UNLISTED' ? 'UNLISTED' : 'PUBLIC';
  const visByName = page.locator(`tp-yt-paper-radio-button[name="${targetVisName}"]`).first();
  const visByExactText = page
    .locator('tp-yt-paper-radio-button')
    .filter({
      hasText:
        visibility === 'UNLISTED'
          ? /^\s*(?:Không công khai|Unlisted)\b/i
          : /^\s*(?:Công khai|Public)\b/i,
    })
    .first();

  for (let step = 0; step < 4; step++) {
    const nameVis = await visByName.isVisible().catch(() => false);
    const textVis = await visByExactText.isVisible().catch(() => false);
    if (nameVis || textVis) break;
    const nextBtn = page.locator('#next-button').first();
    if (!(await nextBtn.isVisible().catch(() => false))) break;
    await human.humanClick(page, nextBtn, { speed });
    await human.randomDelay(800, 1400);
  }

  const visRadio = (await visByName.isVisible().catch(() => false)) ? visByName : visByExactText;
  if (await visRadio.isVisible().catch(() => false)) {
    await visRadio.scrollIntoViewIfNeeded().catch(() => {});
    await human.humanClick(page, visRadio, { speed });
    await human.randomDelay(350, 600);
    const isChecked = await visRadio
      .evaluate((el) => el.getAttribute('aria-checked') === 'true' || el.hasAttribute('checked'))
      .catch(() => false);
    if (!isChecked) {
      await visRadio
        .evaluate((el) => {
          const rc = el.querySelector('#radioContainer');
          if (rc) rc.click();
          else el.click();
        })
        .catch(() => {});
      await human.randomDelay(300, 500);
    }
  }

  if (dryRun) {
    return { ok: true, dryRun: true, message: 'Đã điền thử YouTube Shorts (chưa bấm Xuất bản).' };
  }

  const doneBtn = page.locator('#done-button').first();
  await doneBtn.waitFor({ state: 'visible', timeout: 20000 });
  const doneWait = Date.now();
  while (Date.now() - doneWait < 90000) {
    if (isCancelled && isCancelled()) {
      return { ok: false, status: 'cancelled', message: 'Đã hủy tác vụ.' };
    }
    const disabled = await doneBtn
      .evaluate((el) => Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true')
      .catch(() => true);
    if (!disabled) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  await human.humanClick(page, doneBtn, { speed });
  await page.locator('ytcp-video-share-dialog').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {});
  await human.randomDelay(1800, 2600);

  return { ok: true, message: 'Đã xuất bản YouTube Shorts thành công.' };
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
  const validThumb =
    item.thumbnail_path && fs.existsSync(item.thumbnail_path) ? item.thumbnail_path : '';

  let activeFilePath = item.file_path;
  if (item.needs_variant && !item.is_variant) {
    if (onProgress) onProgress(`🎞️ Video #${item.id}: Đang tạo bản khác mã hash bằng FFmpeg...`);
    const vRes = await videoVariant.createUniqueVideoVariant(item.file_path, {
      variantTag: `v${item.id}_a${item.account_id}`,
    });
    activeFilePath = vRes.outputPath;
    db.updateVideoItem(item.id, {
      file_path: activeFilePath,
      file_size: vRes.sizeBytes,
      is_variant: 1,
      needs_variant: 0,
    });
    db.addLog(
      'info',
      'video',
      `🎞️ Đã tạo bản video khác mã hash cho Video #${item.id} (MD5: ${vRes.originalMd5.slice(0, 8)} → ${vRes.variantMd5.slice(0, 8)}).`
    );
  }

  return await browserManager.withAccountLock(account.id, async () => {
    let hitAuthPause = false;
    try {
      const context = await browserManager.launchContextForAccount(account, { headless: false });
      const page = await browserManager.getOrCreatePage(context);
      await browserManager.bringPageToFront(page).catch(() => {});

      let fbProfileStatus = item.fb_profile_status || 'pending';
      let tiktokStatus = item.tiktok_status || 'pending';
      let youtubeStatus = item.youtube_status || 'pending';
      const pagesStatus = { ...(item.fb_pages_status || {}) };
      const errors = [];

      // 1. Facebook Reels — Trang cá nhân (chạy trước khi chuyển sang Fanpage)
      if (item.post_fb_profile && fbProfileStatus !== 'success') {
        if (onProgress) onProgress(`🎬 Video #${item.id}: Đang đăng FB Reels (Trang cá nhân)...`);
        try {
          const res = await publishToFacebookReels(page, {
            filePath: activeFilePath,
            caption: safeCaption,
            thumbnailPath: validThumb,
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
              filePath: activeFilePath,
              caption: safeCaption,
              thumbnailPath: validThumb,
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
            filePath: activeFilePath,
            caption: safeCaption,
            thumbnailPath: validThumb,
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

      // 4. YouTube Shorts
      if (!hitAuthPause && item.post_youtube && youtubeStatus !== 'success') {
        if (onProgress) onProgress(`🎬 Video #${item.id}: Đang đăng lên YouTube Shorts...`);
        try {
          const res = await publishToYouTube(page, {
            filePath: activeFilePath,
            caption: safeCaption,
            title: item.title || '',
            thumbnailPath: validThumb,
            visibility: 'PUBLIC',
            speed,
            dryRun,
            isCancelled,
          });
          if (res.status === 'paused_auth') {
            hitAuthPause = true;
            youtubeStatus = 'paused_auth';
            errors.push(res.message);
          } else if (res.ok && !dryRun) {
            youtubeStatus = 'success';
          }
        } catch (err) {
          youtubeStatus = 'failed';
          errors.push(`YouTube: ${err.message}`);
        }
        if (!dryRun) {
          db.updateVideoItem(item.id, { youtube_status: youtubeStatus });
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
      if (item.post_youtube) targetsDone.push(youtubeStatus);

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
        youtube_status: youtubeStatus,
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
  buildYouTubeMeta,
  detectYouTubeAuthState,
  openYouTubeLogin,
  publishToYouTube,
  executeVideoItem,
};
