const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const rewriter = require('./rewriter');
const deduper = require('./deduper');

function importFromBdsOutputFolder(folderPath) {
  const cleanDir = String(folderPath || '').trim();
  if (!cleanDir || !fs.existsSync(cleanDir)) {
    throw new Error(`Không tìm thấy thư mục: ${cleanDir}`);
  }

  const postsJsonPath = path.join(cleanDir, 'posts.json');
  if (!fs.existsSync(postsJsonPath)) {
    throw new Error(`Không tìm thấy file posts.json trong: ${cleanDir}`);
  }

  const rawList = JSON.parse(fs.readFileSync(postsJsonPath, 'utf8'));
  if (!Array.isArray(rawList)) {
    throw new Error('File posts.json không đúng định dạng mảng.');
  }

  const settings = db.getAllSettings();
  const existingPostsForDedup = db.listPosts({ limit: 2000 }).map((p) => ({
    id: p.id,
    content_hash: p.content_hash,
    original_text: p.original_text,
    _spec: deduper.extractBdsSpecs(p.original_text || ''),
  }));
  let imported = 0;
  let skippedDuplicate = 0;
  let skippedExisting = 0;

  for (const item of rawList) {
    if (!item) continue;
    if (item.duplicate_of && String(item.duplicate_of).trim()) {
      skippedDuplicate++;
      continue;
    }

    const origText = String(item.text || '').trim();
    const rawImages = Array.isArray(item.images) ? item.images : [];
    if (!origText && rawImages.length === 0) {
      continue;
    }

    const extKey = item.key
      ? `import:${String(item.key).trim()}`
      : `import_hash:${crypto
          .createHash('sha256')
          .update(origText.slice(0, 200))
          .digest('hex')}`;

    const contentHash = db.buildContentHash(origText);
    const smartDup = deduper.findDuplicateInList(
      origText,
      existingPostsForDedup,
      contentHash
    );
    if (
      db.getPostByExternalKey(extKey) ||
      db.getPostByContentHash(contentHash) ||
      smartDup
    ) {
      skippedExisting++;
      continue;
    }

    const sourceImages = [];
    const subFolder = item.folder ? String(item.folder) : '';
    for (const imgName of rawImages) {
      if (!imgName) continue;
      const absPath = path.join(cleanDir, subFolder, String(imgName));
      if (fs.existsSync(absPath)) {
        sourceImages.push({
          imgName: path.basename(String(imgName)),
          absPath,
        });
      }
    }

    if (sourceImages.length === 0 || !rewriter.isRealEstatePost(origText)) {
      skippedDuplicate++;
      continue;
    }

    const editedText = rewriter.applyRuleEdits(origText, settings);
    const created = db.createPost({
      source_id: null,
      external_key: extKey,
      source_url: String(item.link || ''),
      original_text: origText,
      edited_text: editedText,
      images_json: '[]',
      status: 'pending',
      is_saved: 1,
      post_date: String(item.date || ''),
    });

    const postMediaDir = path.join(db.MEDIA_DIR, `post_${created.id}`);
    fs.mkdirSync(postMediaDir, { recursive: true });
    const copiedImages = [];
    const usedNames = new Set();
    for (const srcImg of sourceImages) {
      let fileName = srcImg.imgName;
      if (usedNames.has(fileName)) {
        const ext = path.extname(fileName);
        const base = path.basename(fileName, ext);
        fileName = `${base}_${copiedImages.length + 1}${ext}`;
      }
      usedNames.add(fileName);
      const destPath = path.join(postMediaDir, fileName);
      fs.copyFileSync(srcImg.absPath, destPath);
      copiedImages.push({
        file: `post_${created.id}/${fileName}`,
        path: destPath,
      });
    }
    db.updatePost(created.id, { images_json: JSON.stringify(copiedImages) });
    existingPostsForDedup.push({
      id: created.id,
      content_hash: contentHash,
      original_text: origText,
      _spec: deduper.extractBdsSpecs(origText),
    });
    imported++;
  }

  db.addLog(
    'info',
    'importer',
    `Đã nhập ${imported} bài vào Kho bài từ "${cleanDir}" (bỏ qua trùng: ${skippedDuplicate}, đã có: ${skippedExisting}).`
  );

  return {
    totalInFile: rawList.length,
    imported,
    skippedDuplicate,
    skippedExisting,
  };
}

module.exports = {
  importFromBdsOutputFolder,
};
