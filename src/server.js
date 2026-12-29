const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('./db');
const browserManager = require('./browserManager');
const rewriter = require('./rewriter');
const scheduler = require('./scheduler');
const updater = require('./updater');
const deduper = require('./deduper');
const importer = require('./importer');
const imageFilter = require('./imageFilter');
const videoImporter = require('./videoImporter');
const videoPoster = require('./videoPoster');
const videoVariant = require('./videoVariant');

const PORT = Number(process.env.PORT) || 3456;
const HOST = '127.0.0.1';

function createApp() {
  db.initDb();
  const app = express();

  app.use(express.json({ limit: '5mb' }));
  app.use(express.static(path.join(db.ROOT_DIR, 'public')));
  app.use('/media', express.static(db.MEDIA_DIR));
  app.get('/favicon.ico', (req, res) => res.status(204).end());

  // Status
  app.get('/api/status', (req, res) => {
    res.json({
      stats: db.getDashboardStats(),
      scheduler: scheduler.getState(),
      settings: db.getAllSettings(),
      runtime: {
        rootDir: db.ROOT_DIR,
        platform: process.platform,
      },
    });
  });

  // Accounts
  app.get('/api/chrome-profiles', (req, res) => {
    try {
      res.json({ profiles: browserManager.listLocalChromeProfiles() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/accounts/import-chrome-profile', (req, res) => {
    try {
      const { profile_folder, name } = req.body || {};
      if (!profile_folder) {
        return res.status(400).json({ error: 'Vui lòng chọn profile Chrome.' });
      }
      const created = browserManager.cloneLocalChromeProfile(profile_folder, name);
      res.json(created);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.get('/api/accounts', (req, res) => {
    res.json(db.listAccounts());
  });

  app.post('/api/accounts', (req, res) => {
    const { name, role, profile_url } = req.body || {};
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Vui lòng nhập tên tài khoản.' });
    }
    const created = db.createAccount({
      name: name.trim(),
      role: role || 'both',
      profile_url: (profile_url || '').trim(),
    });
    db.addLog('info', 'account', `Đã thêm tài khoản Chrome "${created.name}".`);
    res.json(created);
  });

  app.put('/api/accounts/:id', (req, res) => {
    const updated = db.updateAccount(Number(req.params.id), req.body || {});
    if (!updated) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    res.json(updated);
  });

  app.delete('/api/accounts/:id', async (req, res) => {
    const id = Number(req.params.id);
    await browserManager.closeAccountBrowser(id);
    db.deleteAccount(id);
    res.json({ ok: true });
  });

  app.post('/api/accounts/:id/open-login', async (req, res) => {
    try {
      const account = db.getAccountById(Number(req.params.id));
      if (!account) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      const result = await browserManager.openLoginWindow(account);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/accounts/:id/check', async (req, res) => {
    try {
      const account = db.getAccountById(Number(req.params.id));
      if (!account) return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      const updated = await browserManager.checkAccountSession(account);
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/accounts/:id/close', async (req, res) => {
    await browserManager.closeAccountBrowser(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/accounts/:id/import-cookies', async (req, res) => {
    try {
      const account = db.getAccountById(Number(req.params.id));
      if (!account) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      }
      const { cookies, facebookOnly } = req.body || {};
      if (!cookies) {
        return res.status(400).json({ error: 'Vui lòng cung cấp nội dung cookie.' });
      }
      const result = await browserManager.importCookiesToAccount(account, cookies, {
        facebookOnly: facebookOnly !== false,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/accounts/:id/fetch-groups', async (req, res) => {
    try {
      const account = db.getAccountById(Number(req.params.id));
      if (!account) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
      }
      const mode = req.body?.mode || 'scan';
      const result = await browserManager.fetchShareableGroups(account, { mode });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.get('/api/accounts/:id/groups', (req, res) => {
    const account = db.getAccountById(Number(req.params.id));
    if (!account) {
      return res.status(404).json({ error: 'Không tìm thấy tài khoản.' });
    }
    const items = Array.isArray(account.scanned_groups)
      ? account.scanned_groups
      : [];
    res.json({
      groups: items.map((g) => g.name),
      groupItems: items,
      scannedAt: account.groups_scanned_at || '',
      total: items.length,
    });
  });

  // Sources
  app.get('/api/sources', (req, res) => {
    res.json(db.listSources());
  });

  app.post('/api/sources', (req, res) => {
    const {
      name,
      url,
      reader_account_id,
      max_posts_per_scan,
      enabled,
      scan_mode,
      scan_date_from,
      scan_date_to,
    } = req.body || {};
    if (!name || !url) {
      return res.status(400).json({ error: 'Vui lòng nhập tên và URL nguồn.' });
    }
    const created = db.createSource({
      name: name.trim(),
      url: url.trim(),
      reader_account_id: reader_account_id ? Number(reader_account_id) : null,
      max_posts_per_scan: Number(max_posts_per_scan) || 5,
      enabled: enabled !== false ? 1 : 0,
      scan_mode: scan_mode || 'latest',
      scan_date_from: scan_date_from || '',
      scan_date_to: scan_date_to || '',
    });
    res.json(created);
  });

  app.put('/api/sources/:id', (req, res) => {
    const updated = db.updateSource(Number(req.params.id), req.body || {});
    if (!updated) return res.status(404).json({ error: 'Không tìm thấy nguồn.' });
    res.json(updated);
  });

  app.delete('/api/sources/:id', (req, res) => {
    db.deleteSource(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/sources/:id/scan', async (req, res) => {
    req.setTimeout(10 * 60 * 1000);
    try {
      const result = await scheduler.runScanSourceNow(Number(req.params.id));
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/sources/scan-all', async (req, res) => {
    req.setTimeout(10 * 60 * 1000);
    try {
      const result = await scheduler.runScanAllNow();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/sources/scan-today', async (req, res) => {
    req.setTimeout(10 * 60 * 1000);
    try {
      const result = await scheduler.runScanTodayToVaultNow();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  // Destinations
  app.get('/api/destinations', (req, res) => {
    res.json(db.listDestinations());
  });

  app.post('/api/destinations', (req, res) => {
    const {
      name,
      type,
      url,
      account_id,
      page_switch_name,
      footer_text,
      rewrite_mode,
      enabled,
      cooldown_minutes,
      share_groups,
      share_groups_json,
    } = req.body || {};
    if (!name || !account_id) {
      return res.status(400).json({ error: 'Vui lòng nhập tên đích và chọn tài khoản Chrome.' });
    }
    const created = db.createDestination({
      name: name.trim(),
      type: type || 'profile',
      url: (url || '').trim(),
      account_id: Number(account_id),
      page_switch_name: (page_switch_name || '').trim(),
      footer_text: footer_text || '',
      rewrite_mode: rewrite_mode || 'rule',
      enabled: enabled !== false ? 1 : 0,
      cooldown_minutes: Number(cooldown_minutes) || 15,
      share_groups,
      share_groups_json,
    });
    res.json(created);
  });

  app.put('/api/destinations/:id', (req, res) => {
    const updated = db.updateDestination(Number(req.params.id), req.body || {});
    if (!updated) return res.status(404).json({ error: 'Không tìm thấy đích đăng.' });
    res.json(updated);
  });

  app.delete('/api/destinations/:id', (req, res) => {
    db.deleteDestination(Number(req.params.id));
    res.json({ ok: true });
  });

  // Posts
  app.get('/api/posts', (req, res) => {
    const status = req.query.status || 'all';
    const saved = req.query.saved || 'all';
    const search = req.query.search || '';
    const area = req.query.area || 'all';
    const todayOnly = req.query.today === '1';
    const limit = Number(req.query.limit) || 50;
    const offset = Number(req.query.offset) || 0;
    const paged = req.query.paged === '1';
    res.json(
      db.listPosts({
        status,
        saved,
        search,
        area,
        todayOnly,
        limit,
        offset,
        returnTotal: paged,
      })
    );
  });

  app.post('/api/posts/cleanup', (req, res) => {
    try {
      const result = db.cleanupNonBdsAndNoImagePosts(rewriter.isRealEstatePost);
      db.addLog(
        'info',
        'system',
        `Đã dọn kho: xóa ${result.deletedNoImage} bài không ảnh và ${result.deletedNonBds} bài không phải BĐS.`
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/posts/scan-duplicates', (req, res) => {
    try {
      const {
        scope = 'saved',
        apply = false,
        action = 'delete',
        deleteIds = null,
      } = req.body || {};

      if (!apply) {
        const posts =
          scope === 'all'
            ? db.listPosts({ limit: 5000 })
            : db.listPosts({ saved: 'saved', limit: 5000 });
        const result = deduper.findDuplicateClusters(posts);
        return res.json({ ok: true, scope, ...result });
      }

      let targetIds = Array.isArray(deleteIds)
        ? deleteIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : null;

      if (!targetIds) {
        const posts =
          scope === 'all'
            ? db.listPosts({ limit: 5000 })
            : db.listPosts({ saved: 'saved', limit: 5000 });
        const scan = deduper.findDuplicateClusters(posts);
        targetIds = scan.clusters.flatMap((c) => c.duplicates.map((d) => d.id));
      }

      let affectedCount = 0;
      if (targetIds.length > 0) {
        if (action === 'unsave') {
          affectedCount = db.bulkSetSaved(targetIds, false);
        } else {
          affectedCount = db.bulkDeletePosts(targetIds);
        }
      }

      db.addLog(
        'info',
        'posts',
        `Lọc bài trùng (${scope}, ${action}): đã xử lý ${affectedCount} bài trùng lặp.`
      );
      res.json({ ok: true, affectedCount, action });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/posts/scan-watermarks', async (req, res) => {
    req.setTimeout(10 * 60 * 1000);
    try {
      const { dryRun = false, action = null } = req.body || {};
      const settings = db.getAllSettings();
      const effectiveAction = action || settings.watermark_action || 'skip_post';
      const posts = db.listPosts({ status: 'all', limit: 5000 });

      const postEntries = [];
      const allPaths = [];
      for (const p of posts) {
        const imgs = db.safeJsonParse(p.images_json || '[]', []);
        const resolved = [];
        for (const img of imgs) {
          const abs =
            img.path && fs.existsSync(img.path)
              ? img.path
              : img.file
              ? path.join(db.MEDIA_DIR, img.file)
              : null;
          if (abs && fs.existsSync(abs)) {
            resolved.push({ img, abs });
            allPaths.push(abs);
          }
        }
        if (resolved.length > 0) postEntries.push({ post: p, resolved });
      }

      const ocrMap = new Map();
      for (let i = 0; i < allPaths.length; i += 120) {
        const chunk = allPaths.slice(i, i + 120);
        const part = await imageFilter.runBatchOcr(chunk);
        for (const [k, v] of part.entries()) ocrMap.set(k, v);
      }

      const flaggedPosts = [];
      let deletedPosts = 0;
      let cleanedImages = 0;

      for (const { post, resolved } of postEntries) {
        const flaggedSet = new Set();
        const reasonSet = new Set();
        for (const r of resolved) {
          const chk = imageFilter.detectWatermarkFromText(
            ocrMap.get(r.abs) || '',
            settings
          );
          if (chk.flagged) {
            flaggedSet.add(r.abs);
            chk.reasons.forEach((rs) => reasonSet.add(rs));
          }
        }
        if (flaggedSet.size === 0) continue;

        const reasons = Array.from(reasonSet);
        flaggedPosts.push({
          id: post.id,
          preview: (post.original_text || '').slice(0, 70),
          flaggedCount: flaggedSet.size,
          totalImages: resolved.length,
          reasons,
        });

        if (!dryRun) {
          if (effectiveAction === 'drop_images' && flaggedSet.size < resolved.length) {
            const kept = resolved
              .filter((r) => !flaggedSet.has(r.abs))
              .map((r) => r.img);
            db.updatePost(post.id, { images_json: JSON.stringify(kept) });
            cleanedImages += flaggedSet.size;
          } else {
            db.deletePost(post.id);
            deletedPosts++;
          }
        }
      }

      if (!dryRun) {
        db.addLog(
          'info',
          'system',
          `Quét logo trên ảnh: phát hiện ${flaggedPosts.length} bài dính logo/SĐT (đã xóa ${deletedPosts} bài, lọc ${cleanedImages} ảnh).`
        );
      }

      res.json({
        scannedPosts: postEntries.length,
        scannedImages: allPaths.length,
        flaggedCount: flaggedPosts.length,
        flaggedPosts,
        deletedPosts,
        cleanedImages,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.get('/api/posts/:id/image/:idx', (req, res) => {
    const post = db.getPostById(Number(req.params.id));
    if (!post) return res.status(404).end();
    const images = db.safeJsonParse(post.images_json || '[]', []);
    const img = images[Number(req.params.idx)];
    if (!img) return res.status(404).end();
    let absPath = null;
    if (img.path && fs.existsSync(img.path)) {
      absPath = img.path;
    } else if (img.file) {
      const fallback = path.join(db.MEDIA_DIR, img.file);
      if (fs.existsSync(fallback)) absPath = fallback;
    }
    if (!absPath) return res.status(404).end();
    res.sendFile(absPath);
  });

  app.post('/api/posts/import-folder', (req, res) => {
    try {
      const folderPath = req.body?.folder_path;
      const result = importer.importFromBdsOutputFolder(folderPath);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/posts/bulk', async (req, res) => {
    try {
      const {
        action,
        ids,
        find,
        replace,
        prefix,
        suffix,
        reapply_rules,
        ai_rewrite,
        status,
        destination_ids,
        allow_repost,
      } = req.body || {};
      const cleanIds = (Array.isArray(ids) ? ids : [])
        .map(Number)
        .filter((n) => Number.isInteger(n) && n > 0);
      if (cleanIds.length === 0) {
        return res.status(400).json({ error: 'Chưa chọn bài viết nào.' });
      }

      if (action === 'delete') {
        const deleted = db.bulkDeletePosts(cleanIds);
        return res.json({ ok: true, count: deleted });
      }
      if (action === 'save' || action === 'unsave') {
        const updated = db.bulkSetSaved(cleanIds, action === 'save');
        return res.json({ ok: true, count: updated });
      }
      if (action === 'ai_rewrite') {
        const settings = db.getAllSettings();
        if (!(settings.ai_api_key || '').trim()) {
          return res
            .status(400)
            .json({ error: 'Chưa cấu hình AI API Key trong phần Cài đặt.' });
        }
        let count = 0;
        let failed = 0;
        let updatedQueuedJobs = 0;
        const updatedPosts = [];
        const errors = [];
        const queuedJobs = db.listJobs({ status: 'queued', limit: 10000 });

        for (let i = 0; i < cleanIds.length; i++) {
          const id = cleanIds[i];
          const post = db.getPostById(id);
          if (!post) continue;
          let editedText = null;
          let lastErr = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              editedText = await rewriter.processPostText(post.original_text, {
                mode: 'ai',
                settings,
                strictAi: true,
              });
              break;
            } catch (err) {
              lastErr = err;
              if (String(err.message || '').includes('429') && attempt === 0) {
                await new Promise((r) => setTimeout(r, 3000));
                continue;
              }
              break;
            }
          }

          if (editedText !== null) {
            const updPost = db.updatePost(id, { edited_text: editedText });
            count++;
            updatedPosts.push({ id, edited_text: editedText });
            for (const job of queuedJobs) {
              if (job.post_id !== id) continue;
              const dest = db.getDestinationById(job.destination_id);
              if (dest && updPost) {
                const finalText = await scheduler.buildFinalTextForDestination(
                  updPost,
                  dest,
                  settings
                );
                db.updateJob(job.id, { final_text: finalText });
                updatedQueuedJobs++;
              }
            }
          } else {
            failed++;
            errors.push({ id, error: lastErr?.message || 'Lỗi AI' });
          }

          if (i + 1 < cleanIds.length) {
            await new Promise((r) => setTimeout(r, 300));
          }
        }

        return res.json({
          ok: true,
          count,
          failed,
          updatedPosts,
          updatedQueuedJobs,
          errors,
        });
      }
      if (action === 'edit') {
        const settings = db.getAllSettings();
        const queuedJobs = db.listJobs({ status: 'queued', limit: 10000 });
        let count = 0;
        for (const id of cleanIds) {
          const post = db.getPostById(id);
          if (!post) continue;
          let text = ai_rewrite
            ? await rewriter.processPostText(post.original_text, {
                mode: 'ai',
                settings,
                strictAi: true,
              })
            : reapply_rules
            ? await rewriter.processPostText(post.original_text, {
                mode: 'rule',
                settings,
              })
            : post.edited_text || post.original_text;
          if (find) {
            text = text.split(String(find)).join(String(replace ?? ''));
          }
          if (prefix && String(prefix).trim()) {
            text = `${String(prefix).trim()}\n\n${text}`;
          }
          if (suffix && String(suffix).trim()) {
            text = `${text}\n\n${String(suffix).trim()}`;
          }
          const updPost = db.updatePost(id, {
            edited_text: text,
            status: status || post.status,
          });
          for (const job of queuedJobs) {
            if (job.post_id !== id) continue;
            const dest = db.getDestinationById(job.destination_id);
            if (dest && updPost) {
              const finalText = await scheduler.buildFinalTextForDestination(
                updPost,
                dest,
                settings
              );
              db.updateJob(job.id, { final_text: finalText });
            }
          }
          count++;
        }
        return res.json({ ok: true, count });
      }
      if (action === 'enqueue') {
        const destIds = (Array.isArray(destination_ids) ? destination_ids : [])
          .map(Number)
          .filter((n) => Number.isInteger(n) && n > 0);
        if (destIds.length === 0) {
          return res.status(400).json({ error: 'Hãy chọn ít nhất 1 đích đăng.' });
        }
        const settings = db.getAllSettings();
        let jobCount = 0;
        for (const id of cleanIds) {
          const post = db.getPostById(id);
          if (!post) continue;
          for (const destId of destIds) {
            const dest = db.getDestinationById(destId);
            if (!dest) continue;
            const finalText = await scheduler.buildFinalTextForDestination(
              post,
              dest,
              settings
            );
            db.createOrGetJob({
              post_id: post.id,
              destination_id: dest.id,
              final_text: finalText,
              forceReset: Boolean(allow_repost),
            });
            jobCount++;
          }
          db.updatePost(post.id, { status: 'approved' });
        }
        return res.json({ ok: true, count: jobCount });
      }

      res.status(400).json({ error: 'Hành động hàng loạt không hợp lệ.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.put('/api/posts/:id', (req, res) => {
    const updated = db.updatePost(Number(req.params.id), req.body || {});
    if (!updated) return res.status(404).json({ error: 'Không tìm thấy bài viết.' });
    res.json(updated);
  });

  app.delete('/api/posts/:id', (req, res) => {
    db.deletePost(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/posts/reapply-rules', async (req, res) => {
    try {
      const scope = String(req.body?.scope || 'all');
      const updateQueuedJobs = req.body?.updateQueuedJobs !== false;
      const settings = db.getAllSettings();
      const targetPosts =
        scope === 'pending'
          ? db.listPosts({ status: 'pending', limit: 100000 })
          : scope === 'saved'
          ? db.listPosts({ saved: 'saved', limit: 100000 })
          : db.listPosts({ limit: 100000 });

      let updatedCount = 0;
      const updatedPostsById = new Map();
      for (const p of targetPosts) {
        const editedText = await rewriter.processPostText(p.original_text, {
          mode: 'rule',
          settings,
        });
        const updatedPost = db.updatePost(p.id, { edited_text: editedText });
        if (updatedPost) {
          updatedPostsById.set(p.id, updatedPost);
          updatedCount++;
        }
      }

      let updatedQueuedJobs = 0;
      if (updateQueuedJobs && updatedPostsById.size > 0) {
        const queuedJobs = db.listJobs({ status: 'queued', limit: 10000 });
        for (const job of queuedJobs) {
          const updatedPost = updatedPostsById.get(job.post_id);
          if (!updatedPost) continue;
          const dest = db.getDestinationById(job.destination_id);
          if (!dest) continue;
          const finalText = await scheduler.buildFinalTextForDestination(
            updatedPost,
            dest,
            settings
          );
          db.updateJob(job.id, { final_text: finalText });
          updatedQueuedJobs++;
        }
      }

      db.addLog(
        'info',
        'posts',
        `Đã áp dụng lại quy tắc (${scope}): ${updatedCount} bài viết, ${updatedQueuedJobs} bài đang chờ trong hàng đợi.`
      );
      res.json({ updatedCount, updatedQueuedJobs, scope });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/posts/:id/rewrite', async (req, res) => {
    try {
      const post = db.getPostById(Number(req.params.id));
      if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết.' });
      const mode = req.body?.mode || 'rule';
      const settings = db.getAllSettings();
      const editedText = await rewriter.processPostText(post.original_text, {
        mode,
        settings,
        strictAi: mode === 'ai',
      });
      const updated = db.updatePost(post.id, { edited_text: editedText });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/posts/:id/enqueue', async (req, res) => {
    try {
      const post = db.getPostById(Number(req.params.id));
      if (!post) return res.status(404).json({ error: 'Không tìm thấy bài viết.' });

      const { destination_ids, run_now, dry_run } = req.body || {};
      const ids = Array.isArray(destination_ids) ? destination_ids.map(Number) : [];
      if (ids.length === 0) {
        return res.status(400).json({ error: 'Hãy chọn ít nhất 1 đích đăng.' });
      }

      const settings = db.getAllSettings();
      const baseText = post.edited_text || post.original_text;
      const jobs = [];

      for (const destId of ids) {
        const dest = db.getDestinationById(destId);
        if (!dest) continue;
        const finalText = await scheduler.buildFinalTextForDestination(
          post,
          dest,
          settings
        );
        const job = db.createOrGetJob({
          post_id: post.id,
          destination_id: dest.id,
          final_text: finalText,
        });
        jobs.push(job);
      }

      db.updatePost(post.id, { status: 'approved' });

      if (run_now && jobs.length > 0) {
        const results = [];
        for (const job of jobs) {
          const r = await scheduler.runSingleJobNow(job.id, {
            dryRun: Boolean(dry_run),
          });
          results.push({ jobId: job.id, ...r });
        }
        return res.json({ jobs, results });
      }

      res.json({ jobs });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  // Jobs
  app.get('/api/jobs', (req, res) => {
    const status = req.query.status || 'all';
    const limit = Number(req.query.limit) || 100;
    res.json(db.listJobs({ status, limit }));
  });

  app.post('/api/jobs/:id/run', async (req, res) => {
    try {
      const dryRun = Boolean(req.body?.dryRun);
      const result = await scheduler.runSingleJobNow(Number(req.params.id), {
        dryRun,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/jobs/:id/retry', async (req, res) => {
    try {
      const job = db.getJobById(Number(req.params.id));
      if (!job) return res.status(404).json({ error: 'Không tìm thấy job.' });
      const post = db.getPostById(job.post_id);
      const dest = db.getDestinationById(job.destination_id);
      let finalText = job.final_text;
      if (post && dest) {
        finalText = await scheduler.buildFinalTextForDestination(
          post,
          dest,
          db.getAllSettings()
        );
      }
      const updated = db.updateJob(job.id, {
        final_text: finalText,
        status: 'queued',
        error_message: '',
      });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.delete('/api/jobs', (req, res) => {
    if (req.query.status === 'queued') {
      const deleted = db.clearQueuedJobs();
      return res.json({ ok: true, deleted });
    }
    res.status(400).json({ error: 'Chỉ hỗ trợ xóa hàng loạt với status=queued.' });
  });

  app.delete('/api/jobs/:id', (req, res) => {
    db.deleteJob(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/jobs/run-queue', (req, res) => {
    try {
      const {
        targets,
        concurrency_mode,
        max_parallel,
        destination_id,
        account_id,
        max_posts,
        action_delay_sec,
        delay_between_posts_sec,
        share_groups,
        idle_browse,
        dry_run,
      } = req.body || {};

      if (Array.isArray(targets) && targets.length > 0) {
        const commonOpts = {
          targets,
          maxPostsPerAccount: max_posts ? Number(max_posts) : 0,
          actionDelaySec:
            action_delay_sec !== undefined && action_delay_sec !== null
              ? Number(action_delay_sec)
              : null,
          delayBetweenPostsSec:
            delay_between_posts_sec !== undefined && delay_between_posts_sec !== null
              ? Number(delay_between_posts_sec)
              : null,
          shareGroups: Array.isArray(share_groups) ? share_groups : null,
          idleBrowse: idle_browse !== undefined ? Boolean(idle_browse) : null,
          dryRun: Boolean(dry_run),
        };
        const result =
          concurrency_mode === 'round_robin'
            ? scheduler.startRoundRobinQueueRun(commonOpts)
            : scheduler.startMultiAccountQueueRun({
                ...commonOpts,
                concurrencyMode: concurrency_mode || null,
                maxParallel: max_parallel ? Number(max_parallel) : null,
              });
        return res.json(result);
      }

      const result = scheduler.startQueueRun({
        destinationId: destination_id ? Number(destination_id) : null,
        accountId: account_id ? Number(account_id) : null,
        maxPosts: max_posts ? Number(max_posts) : 0,
        actionDelaySec:
          action_delay_sec !== undefined && action_delay_sec !== null
            ? Number(action_delay_sec)
            : null,
        delayBetweenPostsSec:
          delay_between_posts_sec !== undefined && delay_between_posts_sec !== null
            ? Number(delay_between_posts_sec)
            : null,
        shareGroups: Array.isArray(share_groups) ? share_groups : null,
        idleBrowse: idle_browse !== undefined ? Boolean(idle_browse) : null,
        dryRun: Boolean(dry_run),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  // Publish Config & Batch Runner
  app.post('/api/publish/run', (req, res) => {
    try {
      const {
        destination_id,
        max_posts,
        action_delay_sec,
        delay_between_posts_sec,
        share_groups,
        order,
        post_source_mode,
        dry_run,
      } = req.body || {};
      const result = scheduler.startBatchPublish({
        destinationId: Number(destination_id),
        maxPosts: Number(max_posts) || 3,
        actionDelaySec: Number(action_delay_sec) || 2,
        delayBetweenPostsSec: Number(delay_between_posts_sec) || 60,
        shareGroups: Array.isArray(share_groups) ? share_groups : null,
        order: order || 'newest',
        postSourceMode: post_source_mode || 'unposted',
        dryRun: Boolean(dry_run),
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/publish/stop', (req, res) => {
    scheduler.stopCurrentBatch();
    res.json({ ok: true });
  });

  app.get('/api/tasks', (req, res) => {
    const s = db.getAllSettings();
    res.json({
      ...scheduler.getState().tasks,
      mode: s.task_concurrency_mode || 'parallel_by_account',
      maxParallel: Number(s.max_parallel_accounts) || 2,
    });
  });

  app.post('/api/tasks/:id/pause', (req, res) => {
    scheduler.pauseTask(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/tasks/:id/resume', (req, res) => {
    try {
      const task = scheduler.resumeTask(Number(req.params.id));
      res.json({ ok: true, task });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tasks/:id/stop', (req, res) => {
    scheduler.stopTask(Number(req.params.id));
    res.json({ ok: true });
  });

  // Favorite Groups
  app.get('/api/favorite-groups', (req, res) => {
    const settings = db.getAllSettings();
    const groups = db.safeJsonParse(settings.favorite_groups_json || '[]', []);
    res.json({ groups });
  });

  app.put('/api/favorite-groups', async (req, res) => {
    try {
      const { urls, groups } = req.body || {};
      let resolved = [];
      if (Array.isArray(groups)) {
        resolved = groups
          .filter((g) => g && g.name)
          .map((g) => ({
            name: String(g.name).trim(),
            url: String(g.url || '').trim(),
          }));
      } else if (Array.isArray(urls)) {
        resolved = await browserManager.resolveGroupUrls(urls);
      } else {
        return res
          .status(400)
          .json({ error: 'Vui lòng cung cấp danh sách urls hoặc groups.' });
      }
      db.setSettings({ favorite_groups_json: JSON.stringify(resolved) });
      db.addLog(
        'info',
        'account',
        `Đã cập nhật ${resolved.length} nhóm quen thuộc.`
      );
      res.json({ groups: resolved });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  // Settings
  app.get('/api/settings', (req, res) => {
    res.json(db.getAllSettings());
  });

  app.put('/api/settings', (req, res) => {
    const updated = db.setSettings(req.body || {});
    res.json(updated);
  });

  app.post('/api/settings/test-rewrite', async (req, res) => {
    try {
      const { text, mode } = req.body || {};
      const settings = db.getAllSettings();
      const result = await rewriter.processPostText(
        text || 'Xin chào mọi người, hôm nay shop về nhiều mẫu mới lắm ạ!',
        { mode: mode || 'rule', settings, strictAi: mode === 'ai' }
      );
      res.json({ result });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  // Logs
  app.get('/api/logs', (req, res) => {
    const limit = Number(req.query.limit) || 100;
    res.json(db.listLogs(limit));
  });

  app.delete('/api/logs', (req, res) => {
    db.clearLogs();
    res.json({ ok: true });
  });

  app.post('/api/server/shutdown', (req, res) => {
    res.json({ ok: true });
    setTimeout(() => process.exit(0), 300);
  });

  // Auto-updater (GitHub)
  app.get('/api/update/status', (req, res) => {
    const s = db.getAllSettings();
    res.json({
      local: updater.getLocalVersion(),
      repo: s.update_repo || 'pongpz/fb-repost-studio',
      branch: s.update_branch || 'main',
    });
  });

  app.get('/api/update/check', async (req, res) => {
    try {
      const result = await updater.checkForUpdate();
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/update/apply', async (req, res) => {
    try {
      const result = await updater.applyUpdate();
      res.json(result);
      updater.scheduleSelfRestart();
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  // Daily Video Scheduler (TikTok + Facebook Reels)
  app.get('/api/videos', (req, res) => {
    const settings = db.getAllSettings();
    const accounts = db.listAccounts();
    const fbPages = db.listDestinations().filter((d) => d.type === 'page');
    const accountId = Number(settings.video_schedule_account_id) || accounts[0]?.id || null;
    const status = String(req.query.status || 'all');
    const items = db.listVideoItems({ status, limit: 500 });
    res.json({
      config: {
        enabled: settings.video_schedule_enabled === '1',
        account_id: accountId ? String(accountId) : '',
        slots: settings.video_schedule_slots || '11:30,20:00',
        jitter_min: Number(settings.video_schedule_jitter_min) || 0,
        post_tiktok: settings.video_schedule_post_tiktok !== '0',
        post_fb_profile: settings.video_schedule_post_fb_profile !== '0',
        post_youtube: settings.video_schedule_post_youtube !== '0',
        fb_page_urls: db.safeJsonParse(settings.video_schedule_post_fb_pages_json || '[]', []),
        folder: settings.video_schedule_folder || '',
        default_hashtags: settings.video_schedule_default_hashtags || '',
        spread_account_ids: db.safeJsonParse(settings.video_spread_account_ids_json || '[]', []),
        spread_page_urls: db.safeJsonParse(settings.video_spread_page_urls_json || '[]', []),
        spread_gap_days: Number(settings.video_spread_gap_days) || 3,
        spread_use_ffmpeg: settings.video_spread_use_ffmpeg !== '0',
        spread_caption_mode: settings.video_spread_caption_mode || 'auto',
      },
      ffmpegAvailable: Boolean(videoVariant.resolveFfmpegPath()),
      items,
      accounts,
      fbPages,
    });
  });

  app.put('/api/videos/config', (req, res) => {
    try {
      const b = req.body || {};
      const slots = db.parseTimeSlots(b.slots || '11:30,20:00').join(',');
      const fbPageUrls = Array.isArray(b.fb_page_urls)
        ? Array.from(new Set(b.fb_page_urls.map((u) => db.normalizeFbPageUrl(u)).filter(Boolean)))
        : [];
      db.setSettings({
        video_schedule_enabled: b.enabled ? '1' : '0',
        video_schedule_account_id: b.account_id ? String(b.account_id) : '',
        video_schedule_slots: slots,
        video_schedule_jitter_min: String(Math.max(0, Math.min(30, Number(b.jitter_min) || 0))),
        video_schedule_post_tiktok: b.post_tiktok === false ? '0' : '1',
        video_schedule_post_fb_profile: b.post_fb_profile === false ? '0' : '1',
        video_schedule_post_youtube: b.post_youtube === false ? '0' : '1',
        video_schedule_post_fb_pages_json: JSON.stringify(fbPageUrls),
        video_schedule_folder: String(b.folder || '').trim(),
        video_schedule_default_hashtags: String(b.default_hashtags || '').trim(),
        ...(Array.isArray(b.spread_account_ids)
          ? { video_spread_account_ids_json: JSON.stringify(b.spread_account_ids.map(Number).filter(Boolean)) }
          : {}),
        ...(Array.isArray(b.spread_page_urls)
          ? {
              video_spread_page_urls_json: JSON.stringify(
                Array.from(new Set(b.spread_page_urls.map((u) => db.normalizeFbPageUrl(u)).filter(Boolean)))
              ),
            }
          : {}),
        ...(b.spread_gap_days !== undefined
          ? { video_spread_gap_days: String(Math.max(1, Math.min(30, Number(b.spread_gap_days) || 3))) }
          : {}),
        ...(b.spread_use_ffmpeg !== undefined
          ? { video_spread_use_ffmpeg: b.spread_use_ffmpeg ? '1' : '0' }
          : {}),
        ...(b.spread_caption_mode !== undefined
          ? { video_spread_caption_mode: String(b.spread_caption_mode || 'auto') }
          : {}),
      });
      let recalculated = null;
      if (b.recalculate) {
        recalculated = db.assignVideoScheduleSlots({
          accountId: b.account_id ? Number(b.account_id) : null,
          slots,
          jitterMin: Number(b.jitter_min) || 0,
          onlyUnscheduled: false,
        });
      }
      res.json({ ok: true, slots, recalculatedCount: recalculated?.updatedCount || 0 });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/videos/scan-folder', (req, res) => {
    try {
      const settings = db.getAllSettings();
      const b = req.body || {};
      const folderPath = String(b.folder_path || settings.video_schedule_folder || '').trim();
      const accountId = Number(b.account_id || settings.video_schedule_account_id) || db.listAccounts()[0]?.id;
      const slots = b.slots || settings.video_schedule_slots || '11:30,20:00';
      const jitterMin = Number(b.jitter_min ?? settings.video_schedule_jitter_min) || 0;
      const postTiktok = b.post_tiktok !== undefined ? Boolean(b.post_tiktok) : settings.video_schedule_post_tiktok !== '0';
      const postFbProfile = b.post_fb_profile !== undefined ? Boolean(b.post_fb_profile) : settings.video_schedule_post_fb_profile !== '0';
      const postYoutube = b.post_youtube !== undefined ? Boolean(b.post_youtube) : settings.video_schedule_post_youtube !== '0';
      const fbPageUrls = Array.isArray(b.fb_page_urls)
        ? b.fb_page_urls
        : db.safeJsonParse(settings.video_schedule_post_fb_pages_json || '[]', []);
      const defaultHashtags = b.default_hashtags !== undefined ? b.default_hashtags : settings.video_schedule_default_hashtags || '';

      const result = videoImporter.scanVideoFolder(folderPath, {
        accountId,
        postTiktok,
        postFbProfile,
        postYoutube,
        fbPageUrls,
        defaultHashtags,
        slots,
        jitterMin,
      });
      db.setSettings({ video_schedule_folder: result.folder });
      db.addLog('info', 'video', `📂 Đã nạp ${result.importedCount} video mới (bỏ qua ${result.skippedCount} trùng) từ "${result.folder}".`);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/videos/add', (req, res) => {
    try {
      const settings = db.getAllSettings();
      const b = req.body || {};
      const filePath = String(b.file_path || '').trim();
      if (!filePath || !fs.existsSync(filePath)) {
        return res.status(400).json({ error: 'Không tìm thấy file video trên máy.' });
      }
      const accountId = Number(b.account_id || settings.video_schedule_account_id) || db.listAccounts()[0]?.id;
      const created = db.createVideoItem({
        account_id: accountId,
        title: b.title || path.basename(filePath, path.extname(filePath)),
        caption: b.caption || '',
        file_path: filePath,
        file_name: path.basename(filePath),
        file_size: fs.statSync(filePath).size || 0,
        post_tiktok: b.post_tiktok === false ? 0 : 1,
        post_fb_profile: b.post_fb_profile === false ? 0 : 1,
        post_youtube: b.post_youtube === false ? 0 : 1,
        fb_page_urls: Array.isArray(b.fb_page_urls) ? b.fb_page_urls : [],
      });
      db.assignVideoScheduleSlots({
        accountId,
        slots: settings.video_schedule_slots || '11:30,20:00',
        jitterMin: Number(settings.video_schedule_jitter_min) || 0,
        onlyUnscheduled: true,
      });
      res.json(db.getVideoItemById(created.id));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.patch('/api/videos/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      const item = db.getVideoItemById(id);
      if (!item) return res.status(404).json({ error: 'Không tìm thấy video.' });
      const b = req.body || {};
      const patch = {};
      if (b.caption !== undefined) patch.caption = String(b.caption);
      if (b.scheduled_at !== undefined) patch.scheduled_at = String(b.scheduled_at);
      if (b.post_tiktok !== undefined) patch.post_tiktok = b.post_tiktok ? 1 : 0;
      if (b.post_fb_profile !== undefined) patch.post_fb_profile = b.post_fb_profile ? 1 : 0;
      if (b.post_youtube !== undefined) patch.post_youtube = b.post_youtube ? 1 : 0;
      if (Array.isArray(b.fb_page_urls)) patch.fb_page_urls = b.fb_page_urls;
      if (b.status !== undefined) {
        patch.status = String(b.status);
        if (b.status === 'queued') {
          patch.error_message = '';
          if (item.tiktok_status === 'failed' || item.tiktok_status === 'paused_auth') patch.tiktok_status = 'pending';
          if (item.fb_profile_status === 'failed' || item.fb_profile_status === 'paused_auth') patch.fb_profile_status = 'pending';
          if (item.youtube_status === 'failed' || item.youtube_status === 'paused_auth') patch.youtube_status = 'pending';
        }
      }
      res.json(db.updateVideoItem(id, patch));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/videos/:id', (req, res) => {
    db.deleteVideoItem(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/videos/bulk-delete', (req, res) => {
    const deleted = db.bulkDeleteVideoItems(req.body?.ids || []);
    res.json({ ok: true, deleted });
  });

  app.post('/api/videos/recalculate-schedule', (req, res) => {
    try {
      const settings = db.getAllSettings();
      const b = req.body || {};
      const result = db.assignVideoScheduleSlots({
        accountId: b.account_id ? Number(b.account_id) : Number(settings.video_schedule_account_id) || null,
        slots: b.slots || settings.video_schedule_slots || '11:30,20:00',
        startDate: b.start_date || null,
        jitterMin: Number(b.jitter_min ?? settings.video_schedule_jitter_min) || 0,
        onlyUnscheduled: false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/videos/:id/run', (req, res) => {
    const id = Number(req.params.id);
    const dryRun = Boolean(req.body?.dryRun);
    scheduler.runVideoItemNow(id, { dryRun }).catch((err) => {
      db.addLog('error', 'video', `Lỗi chạy Video #${id}: ${err.message}`);
    });
    res.json({ ok: true, started: true });
  });

  app.post('/api/videos/open-tiktok-login', async (req, res) => {
    try {
      const settings = db.getAllSettings();
      const accountId = Number(req.body?.account_id || settings.video_schedule_account_id) || db.listAccounts()[0]?.id;
      const result = await videoPoster.openTikTokLogin(accountId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/videos/open-youtube-login', async (req, res) => {
    try {
      const settings = db.getAllSettings();
      const accountId = Number(req.body?.account_id || settings.video_schedule_account_id) || db.listAccounts()[0]?.id;
      const result = await videoPoster.openYouTubeLogin(accountId);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  let spreadInProgress = false;
  app.post('/api/videos/spread-accounts', async (req, res) => {
    if (spreadInProgress) {
      return res.status(409).json({ error: 'Đang rải lịch, vui lòng chờ vài giây...' });
    }
    spreadInProgress = true;
    try {
      const settings = db.getAllSettings();
      const b = req.body || {};
      const targetIds = Array.isArray(b.target_account_ids)
        ? Array.from(new Set(b.target_account_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)))
        : [];
      const targetPageUrls = Array.isArray(b.target_page_urls)
        ? Array.from(new Set(b.target_page_urls.map((u) => db.normalizeFbPageUrl(u)).filter(Boolean)))
        : [];
      if (targetIds.length === 0 && targetPageUrls.length === 0) {
        return res.status(400).json({
          error: 'Vui lòng nhập ít nhất 1 link Fanpage phụ (trên cùng Chrome) hoặc chọn 1 tài khoản phụ.',
        });
      }
      const gapDays = Math.max(1, Math.min(30, Number(b.gap_days) || 3));
      const useFfmpeg = b.use_ffmpeg !== false;
      const captionMode = String(b.caption_mode || 'auto');
      const dedupFromPrimary = b.dedup_from_primary !== false;

      db.setSettings({
        video_spread_account_ids_json: JSON.stringify(targetIds),
        video_spread_page_urls_json: JSON.stringify(targetPageUrls),
        video_spread_gap_days: String(gapDays),
        video_spread_use_ffmpeg: useFfmpeg ? '1' : '0',
        video_spread_caption_mode: captionMode,
      });

      const allQueued = db.listVideoItems({ status: 'queued', limit: 500 });
      const sourceIdsFilter = Array.isArray(b.source_video_ids)
        ? new Set(b.source_video_ids.map(Number))
        : null;
      const primaryVideos = allQueued.filter(
        (v) => !v.source_video_id && (!sourceIdsFilter || sourceIdsFilter.has(v.id))
      );
      if (primaryVideos.length === 0) {
        return res.status(400).json({ error: 'Không có video gốc nào đang Chờ đăng để rải.' });
      }

      let createdCount = 0;
      let skippedCount = 0;

      for (const srcVid of primaryVideos) {
        const baseMs = srcVid.scheduled_at ? new Date(srcVid.scheduled_at).getTime() : Date.now();
        let step = 0;

        // A. Secondary Fanpages on the SAME Chrome profile
        for (const pageUrl of targetPageUrls) {
          if (dedupFromPrimary && Array.isArray(srcVid.fb_page_urls) && srcVid.fb_page_urls.includes(pageUrl)) {
            const remainingPages = srcVid.fb_page_urls.filter((u) => u !== pageUrl);
            if (remainingPages.length > 0 || srcVid.post_fb_profile || srcVid.post_tiktok || srcVid.post_youtube) {
              db.updateVideoItem(srcVid.id, { fb_page_urls: remainingPages });
              srcVid.fb_page_urls = remainingPages;
            }
          }
          step++;
          if (db.getVideoVariantForAccount(srcVid.id, srcVid.account_id, pageUrl)) {
            skippedCount++;
            continue;
          }
          const jitterMs = (Math.floor(Math.random() * 31) - 15) * 60 * 1000;
          const schedIso = new Date(baseMs + step * gapDays * 86400000 + jitterMs).toISOString();
          const newCaption = await videoVariant.rewriteVideoCaption(srcVid.caption, {
            mode: captionMode,
            settings,
          });
          try {
            db.createVideoItem({
              account_id: srcVid.account_id,
              title: srcVid.title || '',
              caption: newCaption,
              file_path: srcVid.file_path,
              file_name: srcVid.file_name,
              file_size: srcVid.file_size,
              thumbnail_path: srcVid.thumbnail_path || '',
              source_video_id: srcVid.id,
              target_page_url: pageUrl,
              is_variant: 0,
              needs_variant: useFfmpeg ? 1 : 0,
              sort_order: srcVid.sort_order,
              post_tiktok: 0,
              post_fb_profile: 0,
              post_youtube: 0,
              fb_page_urls: [pageUrl],
              scheduled_at: schedIso,
              status: 'queued',
            });
            createdCount++;
          } catch {
            skippedCount++;
          }
        }

        // B. Secondary Chrome profiles
        const targets = targetIds.filter((id) => id !== srcVid.account_id);
        for (const accId of targets) {
          step++;
          if (db.getVideoVariantForAccount(srcVid.id, accId, '')) {
            skippedCount++;
            continue;
          }
          const jitterMs = (Math.floor(Math.random() * 31) - 15) * 60 * 1000;
          const schedIso = new Date(baseMs + step * gapDays * 86400000 + jitterMs).toISOString();
          const newCaption = await videoVariant.rewriteVideoCaption(srcVid.caption, {
            mode: captionMode,
            settings,
          });
          db.createVideoItem({
            account_id: accId,
            title: srcVid.title || '',
            caption: newCaption,
            file_path: srcVid.file_path,
            file_name: srcVid.file_name,
            file_size: srcVid.file_size,
            thumbnail_path: srcVid.thumbnail_path || '',
            source_video_id: srcVid.id,
            target_page_url: '',
            is_variant: 0,
            needs_variant: useFfmpeg ? 1 : 0,
            sort_order: srcVid.sort_order,
            post_tiktok: 0,
            post_fb_profile: 1,
            post_youtube: 0,
            fb_page_urls: [],
            scheduled_at: schedIso,
            status: 'queued',
          });
          createdCount++;
        }
      }

      db.addLog(
        'info',
        'video',
        `🔀 Đã rải ${createdCount} lịch đăng lệch ${gapDays} ngày (${targetPageUrls.length} Fanpage cùng Chrome, ${targetIds.length} nick phụ; bỏ qua ${skippedCount} trùng).`
      );
      res.json({
        ok: true,
        createdCount,
        skippedCount,
        gapDays,
        pageTargetsCount: targetPageUrls.length,
        accountTargetsCount: targetIds.length,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/videos/:id/make-variant', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const item = db.getVideoItemById(id);
      if (!item) return res.status(404).json({ error: 'Không tìm thấy video.' });
      if (!item.file_path || !fs.existsSync(item.file_path)) {
        return res.status(400).json({ error: 'Không tìm thấy file video gốc trên máy.' });
      }
      const vRes = await videoVariant.createUniqueVideoVariant(item.file_path, {
        variantTag: `v${item.id}_a${item.account_id}`,
      });
      const updated = db.updateVideoItem(id, {
        file_path: vRes.outputPath,
        file_size: vRes.sizeBytes,
        is_variant: 1,
        needs_variant: 0,
      });
      db.addLog(
        'info',
        'video',
        `🎞️ Đã tạo bản video khác mã hash cho Video #${id} (MD5: ${vRes.originalMd5.slice(0, 8)} → ${vRes.variantMd5.slice(0, 8)}).`
      );
      res.json({
        ok: true,
        originalMd5: vRes.originalMd5,
        variantMd5: vRes.variantMd5,
        item: updated,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.post('/api/videos/:id/rewrite-caption', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const item = db.getVideoItemById(id);
      if (!item) return res.status(404).json({ error: 'Không tìm thấy video.' });
      const settings = db.getAllSettings();
      const newCaption = await videoVariant.rewriteVideoCaption(item.caption, {
        mode: req.body?.mode || 'auto',
        settings,
      });
      const updated = db.updateVideoItem(id, { caption: newCaption });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ error: err.message });
    } finally {
      spreadInProgress = false;
    }
  });

  app.post('/api/videos/clear-spread', (req, res) => {
    const deleted = db.clearSpreadVideoItems();
    db.addLog('info', 'video', `🧹 Đã xóa ${deleted} lịch rải phụ (giữ nguyên video gốc).`);
    res.json({ ok: true, deleted });
  });

  app.get('/api/videos/:id/thumbnail', (req, res) => {
    const item = db.getVideoItemById(Number(req.params.id));
    if (!item || !item.thumbnail_path || !fs.existsSync(item.thumbnail_path)) {
      return res.status(404).end();
    }
    res.sendFile(item.thumbnail_path);
  });

  app.post(
    '/api/videos/:id/thumbnail',
    express.raw({
      type: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/octet-stream'],
      limit: '15mb',
    }),
    (req, res) => {
      try {
        const id = Number(req.params.id);
        const item = db.getVideoItemById(id);
        if (!item) return res.status(404).json({ error: 'Không tìm thấy video.' });
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: 'File ảnh bìa trống hoặc không hợp lệ.' });
        }
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        const ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg';
        const thumbsDir = path.join(db.MEDIA_DIR, 'video_thumbs');
        if (!fs.existsSync(thumbsDir)) {
          fs.mkdirSync(thumbsDir, { recursive: true });
        }
        if (item.thumbnail_path && item.thumbnail_path.startsWith(thumbsDir) && fs.existsSync(item.thumbnail_path)) {
          fs.rmSync(item.thumbnail_path, { force: true });
        }
        const destPath = path.join(thumbsDir, `video_${id}_${Date.now()}${ext}`);
        fs.writeFileSync(destPath, req.body);
        const updated = db.updateVideoItem(id, { thumbnail_path: destPath });
        res.json(updated);
      } catch (err) {
        res.status(500).json({ error: err.message });
      }
    }
  );

  app.delete('/api/videos/:id/thumbnail', (req, res) => {
    const id = Number(req.params.id);
    const item = db.getVideoItemById(id);
    if (!item) return res.status(404).json({ error: 'Không tìm thấy video.' });
    const thumbsDir = path.join(db.MEDIA_DIR, 'video_thumbs');
    if (item.thumbnail_path && item.thumbnail_path.startsWith(thumbsDir) && fs.existsSync(item.thumbnail_path)) {
      fs.rmSync(item.thumbnail_path, { force: true });
    }
    db.updateVideoItem(id, { thumbnail_path: '' });
    res.json({ ok: true });
  });

  app.get('/api/videos/:id/stream', (req, res) => {
    const item = db.getVideoItemById(Number(req.params.id));
    if (!item || !item.file_path || !fs.existsSync(item.file_path)) {
      return res.status(404).end();
    }
    const stat = fs.statSync(item.file_path);
    const fileSize = stat.size;
    const range = req.headers.range;
    const ext = path.extname(item.file_path).toLowerCase();
    const mime = ext === '.mov' ? 'video/quicktime' : ext === '.webm' ? 'video/webm' : 'video/mp4';

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);
      const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
      const chunksize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunksize,
        'Content-Type': mime,
      });
      fs.createReadStream(item.file_path, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': mime,
      });
      fs.createReadStream(item.file_path).pipe(res);
    }
  });

  return app;
}

function scrubLeakedForeignPhonesOnStartup() {
  const settings = db.getAllSettings();
  if (rewriter.extractNormalizedPhones(settings.contact_replacement || '').length === 0) {
    return { cleanedPosts: 0, cleanedJobs: 0 };
  }
  let cleanedPosts = 0;
  for (const p of db.listPosts({ limit: 100000 })) {
    if (!p.edited_text) continue;
    if (rewriter.findForeignPhones(p.edited_text, settings).length > 0) {
      const res = rewriter.sanitizeForeignPhones(p.edited_text, settings);
      db.updatePost(p.id, { edited_text: res.text });
      cleanedPosts++;
    }
  }
  let cleanedJobs = 0;
  for (const j of db.listJobs({ status: 'queued', limit: 10000 })) {
    if (!j.final_text) continue;
    if (rewriter.findForeignPhones(j.final_text, settings).length > 0) {
      const res = rewriter.sanitizeForeignPhones(j.final_text, settings);
      db.updateJob(j.id, { final_text: res.text });
      cleanedJobs++;
    }
  }
  if (cleanedPosts > 0 || cleanedJobs > 0) {
    db.addLog(
      'warn',
      'startup',
      `🛡️ Khởi động: Đã tự động dọn SĐT lạ khỏi ${cleanedPosts} bài viết và ${cleanedJobs} bài chờ đăng.`
    );
  }
  return { cleanedPosts, cleanedJobs };
}

if (require.main === module) {
  const app = createApp();
  scrubLeakedForeignPhonesOnStartup();
  scheduler.recoverInterruptedTasks({ autoPump: true });
  scheduler.startScheduler();
  app.listen(PORT, HOST, () => {
    console.log(`FB Repost Studio đang chạy tại http://${HOST}:${PORT}`);
  });
}

module.exports = { createApp, scrubLeakedForeignPhonesOnStartup };
