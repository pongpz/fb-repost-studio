const cursorMap = new WeakMap();

function randBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randInt(min, max) {
  return Math.floor(randBetween(min, max + 1));
}

function randomDelay(minMs, maxMs) {
  const ms = randInt(minMs, maxMs);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getSpeedFactor(speed = 'normal') {
  if (speed === 'fast') return 0.55;
  if (speed === 'slow') return 1.6;
  return 1.0;
}

function getCursor(page) {
  if (!cursorMap.has(page)) {
    cursorMap.set(page, { x: randInt(120, 320), y: randInt(120, 260) });
  }
  return cursorMap.get(page);
}

function setCursor(page, x, y) {
  cursorMap.set(page, { x, y });
}

function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function generateBezierPoints(x0, y0, x1, y1, steps = 22) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const spread = Math.min(90, Math.max(12, dist * 0.22));

  const cx1 = x0 + dx * randBetween(0.2, 0.45) + randBetween(-spread, spread);
  const cy1 = y0 + dy * randBetween(0.15, 0.45) + randBetween(-spread, spread);
  const cx2 = x0 + dx * randBetween(0.55, 0.85) + randBetween(-spread, spread);
  const cy2 = y0 + dy * randBetween(0.55, 0.85) + randBetween(-spread, spread);

  const points = [];
  const count = Math.max(6, steps);
  for (let i = 1; i <= count; i++) {
    const t = easeInOutQuad(i / count);
    const u = 1 - t;
    const x =
      u * u * u * x0 +
      3 * u * u * t * cx1 +
      3 * u * t * t * cx2 +
      t * t * t * x1;
    const y =
      u * u * u * y0 +
      3 * u * u * t * cy1 +
      3 * u * t * t * cy2 +
      t * t * t * y1;
    points.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
  }
  return points;
}

async function humanMoveTo(page, targetX, targetY, speed = 'normal') {
  const factor = getSpeedFactor(speed);
  const start = getCursor(page);
  const dist = Math.hypot(targetX - start.x, targetY - start.y);
  const steps = Math.min(35, Math.max(10, Math.round(dist / 22)));
  const points = generateBezierPoints(start.x, start.y, targetX, targetY, steps);

  for (const pt of points) {
    await page.mouse.move(pt.x, pt.y);
    const stepDelay = Math.max(4, Math.round(randBetween(6, 18) * factor));
    await new Promise((r) => setTimeout(r, stepDelay));
  }
  setCursor(page, targetX, targetY);
}

async function humanClick(page, locator, options = {}) {
  const { speed = 'normal', offsetRatio = 0.25, timeout = 15000 } = options;
  const factor = getSpeedFactor(speed);

  await locator.waitFor({ state: 'visible', timeout });
  await locator.scrollIntoViewIfNeeded();
  await randomDelay(Math.round(80 * factor), Math.round(180 * factor));

  const box = await locator.boundingBox();
  if (!box || box.width < 2 || box.height < 2) {
    await locator.click();
    return;
  }

  const marginX = box.width * Math.min(0.35, offsetRatio);
  const marginY = box.height * Math.min(0.35, offsetRatio);
  const targetX = randBetween(box.x + marginX, box.x + box.width - marginX);
  const targetY = randBetween(box.y + marginY, box.y + box.height - marginY);

  await humanMoveTo(page, targetX, targetY, speed);
  await randomDelay(Math.round(80 * factor), Math.round(200 * factor));
  await page.mouse.down();
  await randomDelay(Math.round(45 * factor), Math.round(110 * factor));
  await page.mouse.up();
}

async function humanScroll(page, distancePx = 600, speed = 'normal') {
  const factor = getSpeedFactor(speed);
  const direction = distancePx >= 0 ? 1 : -1;
  let remaining = Math.abs(distancePx);

  while (remaining > 0) {
    const chunk = Math.min(remaining, randInt(180, 380));
    await page.mouse.wheel(0, chunk * direction);
    remaining -= chunk;
    await randomDelay(Math.round(180 * factor), Math.round(450 * factor));
  }
}

async function dismissTypeaheadIfOpen(page) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const isOpen = await page
      .evaluate(() => {
        const active = document.activeElement;
        if (
          active &&
          (active.getAttribute('aria-expanded') === 'true' ||
            Boolean(active.getAttribute('aria-activedescendant')))
        ) {
          return true;
        }
        const popups = document.querySelectorAll(
          '[role="listbox"], [role="option"]'
        );
        for (const el of popups) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return true;
        }
        return false;
      })
      .catch(() => false);
    if (!isOpen) break;
    await page.keyboard.press('Escape').catch(() => {});
    await new Promise((r) => setTimeout(r, 80));
  }
}

async function pasteChunkOnActiveElement(page, chunk) {
  return await page
    .evaluate((text) => {
      const el = document.activeElement;
      if (!el) return false;
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const evt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      el.dispatchEvent(evt);
      return true;
    }, chunk)
    .catch(() => false);
}

async function humanType(page, text, speed = 'normal') {
  const factor = getSpeedFactor(speed);
  const lines = String(text || '').split(/\r?\n/);

  const useFacebookPaste = await page
    .evaluate(
      () =>
        location.hostname.includes('facebook.com') &&
        Boolean(document.activeElement?.isContentEditable)
    )
    .catch(() => false);

  if (useFacebookPaste) {
    let pasteWorked = true;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const chunk =
        lines[lineIdx] + (lineIdx < lines.length - 1 ? '\n' : '');
      if (chunk.length > 0) {
        const beforeLen = await page
          .evaluate(() => (document.activeElement?.innerText || '').length)
          .catch(() => 0);
        await pasteChunkOnActiveElement(page, chunk);
        await randomDelay(
          Math.round(90 * factor),
          Math.round(210 * factor)
        );
        if (lineIdx === 0 && chunk.trim().length > 0) {
          const afterLen = await page
            .evaluate(() => (document.activeElement?.innerText || '').length)
            .catch(() => 0);
          if (afterLen <= beforeLen) {
            pasteWorked = false;
            break;
          }
        }
      }
    }
    if (pasteWorked) {
      await dismissTypeaheadIfOpen(page);
      return;
    }
  }

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    if (line.length > 0) {
      const words = line.split(/(\s+)/);
      let i = 0;
      while (i < words.length) {
        const chunkSize = randInt(2, 5);
        const chunk = words.slice(i, i + chunkSize).join('');
        if (chunk.length > 0) {
          await page.keyboard.insertText(chunk);
          await randomDelay(
            Math.round(45 * factor),
            Math.round(140 * factor)
          );
        }
        i += chunkSize;
      }
    }
    if (lineIdx < lines.length - 1) {
      await dismissTypeaheadIfOpen(page);
      await page.keyboard.press('Shift+Enter');
      await randomDelay(Math.round(90 * factor), Math.round(200 * factor));
    }
  }
  await dismissTypeaheadIfOpen(page);
}

async function attachVisualCursor(page) {
  await page
    .evaluate(() => {
      if (document.getElementById('__fb_repost_cursor')) return;
      const root = document.documentElement || document.body;
      if (!root) return;

      const wrap = document.createElement('div');
      wrap.id = '__fb_repost_cursor';
      wrap.style.cssText =
        'position:fixed;top:0;left:0;width:24px;height:24px;pointer-events:none;z-index:2147483647;user-select:none;transform:translate(-100px,-100px);transition:transform 16ms linear;';
      wrap.innerHTML =
        '<svg width="22" height="22" viewBox="0 0 24 24" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,0.45));"><path d="M3 2l7.2 18.5 2.7-6.6 6.6-2.7z" fill="#2563eb" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
        '<div id="__fb_repost_ripple" style="position:absolute;top:-6px;left:-6px;width:18px;height:18px;border-radius:50%;border:2px solid #2563eb;opacity:0;transform:scale(0.4);transition:opacity 180ms,transform 180ms;"></div>';
      root.appendChild(wrap);

      window.addEventListener(
        'mousemove',
        (e) => {
          wrap.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
        },
        { passive: true }
      );
      window.addEventListener(
        'mousedown',
        () => {
          const r = document.getElementById('__fb_repost_ripple');
          if (!r) return;
          r.style.opacity = '0.9';
          r.style.transform = 'scale(1.4)';
          setTimeout(() => {
            r.style.opacity = '0';
            r.style.transform = 'scale(0.4)';
          }, 180);
        },
        { passive: true }
      );
    })
    .catch(() => {});
}

async function humanWander(page, durationMs = 1500, speed = 'normal') {
  const total = Math.max(300, Number(durationMs) || 1500);
  const endAt = Date.now() + total;
  const factor = getSpeedFactor(speed);

  while (Date.now() + 260 < endAt) {
    const cur = getCursor(page);
    const angle = randBetween(0, Math.PI * 2);
    const dist = randBetween(120, 420);
    const nx = Math.max(160, Math.min(1120, Math.round(cur.x + Math.cos(angle) * dist)));
    const ny = Math.max(120, Math.min(740, Math.round(cur.y + Math.sin(angle) * dist)));

    await humanMoveTo(page, nx, ny, speed).catch(() => {});
    const remaining = endAt - Date.now();
    if (remaining <= 0) break;
    const pause = Math.min(
      remaining,
      randInt(Math.round(250 * factor), Math.round(650 * factor))
    );
    if (pause > 0) {
      await new Promise((r) => setTimeout(r, pause));
    }
  }

  const left = endAt - Date.now();
  if (left > 0) {
    await new Promise((r) => setTimeout(r, left));
  }
}

module.exports = {
  randomDelay,
  generateBezierPoints,
  humanMoveTo,
  humanClick,
  humanScroll,
  humanType,
  attachVisualCursor,
  humanWander,
};
