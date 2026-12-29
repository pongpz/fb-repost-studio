const fs = require('fs');
const path = require('path');
const db = require('./db');

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);

function isVideoFile(fileName) {
  return VIDEO_EXTENSIONS.has(path.extname(String(fileName || '')).toLowerCase());
}

function buildDefaultCaption(fileName, defaultHashtags = '') {
  const base = path
    .basename(fileName, path.extname(fileName))
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tags = String(defaultHashtags || '').trim();
  if (tags) {
    return base ? `${base}\n\n${tags}` : tags;
  }
  return base;
}

function scanVideoFolder(folderPath, opts = {}) {
  const absFolder = path.resolve(String(folderPath || '').trim());
  if (!folderPath || !fs.existsSync(absFolder)) {
    throw new Error(`Không tìm thấy thư mục video: ${folderPath || '(trống)'}`);
  }
  const stat = fs.statSync(absFolder);
  if (!stat.isDirectory()) {
    throw new Error(`Đường dẫn không phải thư mục: ${absFolder}`);
  }

  const accountId = Number(opts.accountId);
  if (!accountId) {
    throw new Error('Vui lòng chọn tài khoản Chrome trước khi nạp thư mục video.');
  }

  const entries = fs.readdirSync(absFolder, { withFileTypes: true });
  const videoFiles = entries
    .filter((e) => e.isFile() && isVideoFile(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  let importedCount = 0;
  let skippedCount = 0;
  const createdItems = [];

  for (let i = 0; i < videoFiles.length; i++) {
    const fileName = videoFiles[i];
    const absPath = path.join(absFolder, fileName);
    const existing = db.getVideoItemByFilePath(accountId, absPath);
    if (existing) {
      skippedCount++;
      continue;
    }

    const fileSize = fs.statSync(absPath).size || 0;
    const sidecarTxt = path.join(
      absFolder,
      `${path.basename(fileName, path.extname(fileName))}.txt`
    );
    let caption = '';
    if (fs.existsSync(sidecarTxt)) {
      caption = fs.readFileSync(sidecarTxt, 'utf8').trim();
    }
    if (!caption) {
      caption = buildDefaultCaption(fileName, opts.defaultHashtags || '');
    }

    const baseNoExt = path.basename(fileName, path.extname(fileName));
    let thumbnailPath = '';
    for (const imgExt of ['.jpg', '.jpeg', '.png', '.webp']) {
      const candidate = path.join(absFolder, `${baseNoExt}${imgExt}`);
      if (fs.existsSync(candidate)) {
        thumbnailPath = candidate;
        break;
      }
    }

    const created = db.createVideoItem({
      account_id: accountId,
      title: baseNoExt,
      caption,
      file_path: absPath,
      file_name: fileName,
      file_size: fileSize,
      thumbnail_path: thumbnailPath,
      sort_order: i + 1,
      post_tiktok: opts.postTiktok === false || opts.postTiktok === 0 ? 0 : 1,
      post_fb_profile: opts.postFbProfile === false || opts.postFbProfile === 0 ? 0 : 1,
      post_youtube: opts.postYoutube === false || opts.postYoutube === 0 ? 0 : 1,
      fb_page_urls: Array.isArray(opts.fbPageUrls) ? opts.fbPageUrls : [],
      status: 'queued',
    });
    createdItems.push(created);
    importedCount++;
  }

  db.assignVideoScheduleSlots({
    accountId,
    slots: opts.slots || ['11:30', '20:00'],
    startDate: opts.startDate || null,
    jitterMin: opts.jitterMin || 0,
    onlyUnscheduled: true,
  });

  const refreshed = createdItems.map((item) => db.getVideoItemById(item.id));
  return {
    folder: absFolder,
    totalFiles: videoFiles.length,
    importedCount,
    skippedCount,
    items: refreshed,
  };
}

module.exports = {
  VIDEO_EXTENSIONS,
  isVideoFile,
  buildDefaultCaption,
  scanVideoFolder,
};
