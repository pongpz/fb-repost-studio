process.env.DISABLE_WIN_NOTIFY = '1';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright');

const db = require('../src/db');
const rewriter = require('../src/rewriter');
const human = require('../src/human');
const scraper = require('../src/scraper');
const poster = require('../src/poster');
const scheduler = require('../src/scheduler');
const imageFilter = require('../src/imageFilter');

async function runTests() {
  console.log('1. Testing SQLite database & deduplication...');
  const tmpDb = path.join(os.tmpdir(), `fb_repost_test_${Date.now()}.db`);
  db.initDb(tmpDb);

  const acc = db.createAccount({ name: 'Test Acc', role: 'both' });
  assert.ok(acc.id > 0);

  const src = db.createSource({
    name: 'Test Source',
    url: 'https://www.facebook.com/test',
    reader_account_id: acc.id,
  });
  assert.ok(src.id > 0);

  const dest = db.createDestination({
    name: 'Test Page',
    type: 'page',
    url: 'https://www.facebook.com/testpage',
    account_id: acc.id,
  });
  assert.ok(dest.id > 0);

  const p1 = db.createPost({
    source_id: src.id,
    external_key: 'url:https://www.facebook.com/test/posts/123',
    original_text: 'Bài viết gốc',
    edited_text: 'Bài viết đã sửa',
  });
  assert.ok(p1.id > 0);

  let dupCaught = false;
  try {
    db.createPost({
      source_id: src.id,
      external_key: 'url:https://www.facebook.com/test/posts/123',
      original_text: 'Trùng',
    });
  } catch {
    dupCaught = true;
  }
  assert.strictEqual(dupCaught, true, 'Duplicate external_key should throw');

  const j1 = db.createOrGetJob({
    post_id: p1.id,
    destination_id: dest.id,
    final_text: 'Hello',
  });
  const j2 = db.createOrGetJob({
    post_id: p1.id,
    destination_id: dest.id,
    final_text: 'Hello',
  });
  assert.strictEqual(j1.id, j2.id, 'Job deduplication should return same job');

  const dest2 = db.createDestination({
    name: 'Test Dest 2',
    type: 'profile',
    url: '',
    account_id: acc.id,
  });
  const reassigned = db.reassignJobToDestination(j1.id, dest2.id, 'Reassigned text');
  assert.strictEqual(reassigned.destination_id, dest2.id);
  assert.strictEqual(reassigned.final_text, 'Reassigned text');

  assert.strictEqual(
    poster.stripGroupSearchSymbols('MUA BÁN BẤT ĐỘNG SẢN BÀ RỊA VŨNG TÀU ✓⃝'),
    'MUA BÁN BẤT ĐỘNG SẢN BÀ RỊA VŨNG TÀU'
  );
  assert.strictEqual(
    poster.stripGroupSearchSymbols('Bất Động Sản Bà Rịa Vũng Tàu ✅'),
    'Bất Động Sản Bà Rịa Vũng Tàu'
  );
  assert.strictEqual(poster.isOnHomeFeedUrl('https://www.facebook.com/'), true);
  assert.strictEqual(poster.isOnHomeFeedUrl('https://www.facebook.com/home.php?sk=h_chr'), true);
  assert.strictEqual(poster.isOnHomeFeedUrl('https://www.facebook.com/post/create'), false);

  assert.strictEqual(db.bulkSetSaved([p1.id], 1), 1);
  assert.strictEqual(db.getPostById(p1.id).is_saved, 1);
  assert.strictEqual(db.bulkDeletePosts([p1.id]), 1);
  assert.strictEqual(db.getPostById(p1.id), undefined);

  const fixedNow = new Date(2026, 11, 12, 15, 0, 0);
  assert.strictEqual(scraper.parseFacebookDate('2 giờ', fixedNow), '2026-12-12');
  assert.strictEqual(scraper.parseFacebookDate('3 giờ, 3 giờ trước', fixedNow), '2026-12-12');
  assert.strictEqual(scraper.parseFacebookDate('4h', fixedNow), '2026-12-12');
  assert.strictEqual(scraper.parseFacebookDate('3g', fixedNow), '2026-12-12');
  assert.strictEqual(scraper.parseFacebookDate('45p ·', fixedNow), '2026-12-12');
  assert.strictEqual(scraper.parseFacebookDate('1 ngày', fixedNow), '2026-12-11');
  assert.strictEqual(scraper.parseFacebookDate('2 ngày', fixedNow), '2026-12-10');
  assert.strictEqual(scraper.parseFacebookDate('Hôm qua lúc 10:00', fixedNow), '2026-12-11');
  assert.strictEqual(scraper.parseFacebookDate('5 tháng 12, 2026', fixedNow), '2026-12-05');
  assert.strictEqual(scraper.parseFacebookDate('December 10, 2026', fixedNow), '2026-12-10');
  assert.strictEqual(scraper.parseFacebookDate('DT 320M2 - ngang 10.5M x32M - Full thổ cư', fixedNow), '');
  assert.strictEqual(scraper.parseFacebookDate('NGANG 10x20M - 200m2 Full thổ cư', fixedNow), '');
  assert.strictEqual(scraper.parseFacebookDate('Cách biển chỉ 5 phút', fixedNow), '');

  const store = scraper.createStoryDateStore();
  scraper.extractStoryMetaFromJson(
    {
      creation_time: 1797566800,
      url: 'https://www.facebook.com/demoland1010/posts/pfbid028KqpuQvbn9m42sHgm9NeD',
      message: { text: 'MẶT TIỀN NGUYỄN CHÍ THANH - TT LONG HẢI' },
    },
    store
  );
  assert.strictEqual(
    scraper.lookupStoryDate(store, 'https://www.facebook.com/demoland1010/posts/pfbid028KqpuQvbn9m42sHgm9NeD', ''),
    '2026-12-18'
  );
  assert.strictEqual(
    scraper.lookupStoryDate(store, '', 'MẶT TIỀN NGUYỄN CHÍ THANH - TT LONG HẢI'),
    '2026-12-18'
  );

  assert.strictEqual(
    rewriter.isRealEstatePost('1 mẫu 2 biển Phước Hải - phân lô tách thửa quá ok ạ Giá chỉ 2x tỷ'),
    true
  );
  assert.strictEqual(
    rewriter.isRealEstatePost('500k nhạc lộn xộn Chờ iu Chill Phước Hải tuyệt zời cuối tuần ạ'),
    false
  );
  assert.strictEqual(
    rewriter.isRealEstatePost('Đừng sống quá tùy tiện với những thứ có tính tích lũy.'),
    false
  );

  const pSearch = db.createPost({
    source_id: src.id,
    external_key: 'url:https://www.facebook.com/test/posts/search1',
    original_text: 'BÁN ĐẤT THỊ TRẤN PHƯỚC HẢI 1000M2 GIÁ 2 TỶ',
    edited_text: 'BÁN ĐẤT THỊ TRẤN PHƯỚC HẢI 1000M2 GIÁ 2 TỶ',
    is_saved: 1,
  });
  const searchRes = db.listPosts({ saved: 'saved', search: 'phuoc hai 1000m2', returnTotal: true });
  assert.strictEqual(searchRes.total, 1);
  assert.strictEqual(searchRes.items[0].id, pSearch.id);

  const { todayYmd, startIso, endIso } = db.getLocalDayBoundsIso();
  assert.ok(db.getTodayPostByKeyOrHash(pSearch.external_key, pSearch.content_hash, todayYmd, startIso, endIso));
  const pOldImport = db.createPost({
    source_id: null,
    external_key: 'import:old_1',
    original_text: 'BÁN ĐẤT ĐỎ 500M2 GIÁ 1 TỶ',
    edited_text: 'BÁN ĐẤT ĐỎ 500M2 GIÁ 1 TỶ',
    is_saved: 1,
  });
  assert.strictEqual(
    db.getTodayPostByKeyOrHash(pOldImport.external_key, pOldImport.content_hash, todayYmd, startIso, endIso),
    undefined
  );

  // Test shuffleQueuedJobs()
  const shPosts = [1, 2, 3, 4].map((n) =>
    db.createPost({
      source_id: src.id,
      external_key: `sh_key_${n}`,
      original_text: `Bán đất Phước Hải ${n}00m2 giá ${n} tỷ`,
      edited_text: `Bán đất Phước Hải ${n}00m2 giá ${n} tỷ`,
    })
  );
  const shJobs = shPosts.map((sp) =>
    db.createOrGetJob({ post_id: sp.id, destination_id: dest.id, final_text: sp.edited_text })
  );
  const origOrder = db.listJobs({ status: 'queued', limit: 20 }).map((j) => j.id);
  assert.deepStrictEqual(origOrder, shJobs.map((j) => j.id));
  const shRes = db.shuffleQueuedJobs();
  assert.strictEqual(shRes.shuffledCount, 4);
  const afterOrder = db.listJobs({ status: 'queued', limit: 20 }).map((j) => j.id);
  assert.deepStrictEqual(afterOrder, shRes.order);
  assert.notDeepStrictEqual(afterOrder, origOrder);

  db.closeDb();
  try { fs.unlinkSync(tmpDb); } catch {}
  console.log('   OK: SQLite & deduplication passed.');

  console.log('2. Testing rewriter (Spintax, rules, AI fallback)...');
  const spintaxOut = rewriter.expandSpintax('{Chào|Hi} bạn');
  assert.ok(spintaxOut === 'Chào bạn' || spintaxOut === 'Hi bạn');

  const ruleOut = rewriter.applyRuleEdits(
    'Shop ABC bán áo đẹp',
    {
      rule_replacements_json: JSON.stringify([{ find: 'Shop ABC', replace: 'Shop XYZ' }]),
      default_footer: 'Inbox ngay!',
      default_hashtags: '#thoitrang',
    },
    { footer_text: 'Page XYZ' }
  );
  assert.ok(ruleOut.includes('Shop XYZ'));
  assert.ok(ruleOut.includes('Inbox ngay!'));
  assert.ok(ruleOut.includes('Page XYZ'));
  assert.ok(ruleOut.includes('#thoitrang'));

  const aiFallback = await rewriter.processPostText('Nội dung test', {
    mode: 'ai',
    settings: { ai_api_key: '', default_footer: 'Footer' },
  });
  assert.ok(aiFallback.includes('Nội dung test'));

  const bdsSettings = {
    contact_replacement: 'LH 0900.111.222 Minh',
    strip_phone_and_names: 'Lan',
    hashtag_blank_lines: '3',
    hashtags_phuoc_hai: '#phuochai #bdsphuochai',
    hashtags_dat_do: '#datdo #bdsdatdo',
    hashtags_other: '#bdsbariavungtau #chinhchu',
  };
  const phPost = rewriter.applyRuleEdits(
    'THỊ TRẤN PHƯỚC HẢI - ĐẤT ĐỎ - BRVT\nGiá 1TỶ9\nLH 0911222333 Lan nắm chủ #datbienphuochai Ẩn bớt',
    bdsSettings
  );
  assert.ok(!phPost.includes('0911222333'));
  assert.ok(!phPost.includes('Lan'));
  assert.ok(phPost.includes('LH 0900.111.222 Minh\n\n\n#phuochai #bdsphuochai'));

  const ddPost = rewriter.applyRuleEdits(
    'XÃ ĐẤT ĐỎ - TP HCM\nGiá 2 tỷ\nLh 0912.345.678',
    bdsSettings
  );
  assert.ok(!ddPost.includes('0912.345.678'));
  assert.ok(ddPost.includes('LH 0900.111.222 Minh\n\n\n#datdo #bdsdatdo'));

  const otherPost = rewriter.applyRuleEdits(
    'LONG HẢI - BRVT\nGiá 3 tỷ\nLH 0911222333 Lan lv chủ',
    bdsSettings
  );
  assert.ok(otherPost.includes('#longhai'));
  assert.ok(!otherPost.includes('#phuochai'));
  assert.ok(!otherPost.includes('#datdo'));

  const wrappedPost = rewriter.applyRuleEdits(
    'ĐẤT ĐỎ - MẶT TIỀN ĐƯỜNG\nGiá: 1 tỷ 499 (bớt lộc)\nLiên hệ:0966111222 xem đất làm\nviệc chủ giá tốt\n#bdsphuochai',
    bdsSettings
  );
  assert.ok(!wrappedPost.includes('0966111222'));
  assert.ok(!wrappedPost.includes('việc chủ giá tốt'));
  assert.ok(wrappedPost.includes('Giá: 1 tỷ 499 (bớt lộc)'));
  assert.ok(wrappedPost.includes('LH 0900.111.222 Minh'));

  const midLineRoad = rewriter.applyRuleEdits(
    'Mặt tiền ĐT 44A Phước Hải - Giá 2 tỷ (LH: 0911.222.333 xem đất)',
    bdsSettings
  );
  assert.ok(midLineRoad.includes('Mặt tiền ĐT 44A Phước Hải - Giá 2 tỷ'));
  assert.ok(!midLineRoad.includes('0911.222.333'));

  const emojiPhone = rewriter.applyRuleEdits(
    'Bán đất Phước Hải 100m2\n📞0966111222 gặp Lan',
    bdsSettings
  );
  assert.ok(!emojiPhone.includes('0966111222'));
  assert.ok(!emojiPhone.includes('📞'));

  const nonPhoneText = 'Ngày 03/05/2026 - 100m2 - ĐT 44A - 645m2 - 6,5km';
  assert.deepStrictEqual(rewriter.findForeignPhones(nonPhoneText, bdsSettings), []);
  assert.ok(rewriter.applyRuleEdits(nonPhoneText, bdsSettings).includes(nonPhoneText));

  const sanRes = rewriter.sanitizeForeignPhones(
    'Bán đất Phước Hải\nLiên hệ ngay 0966111222\nLH 0900.111.222 Minh\n\n\n#phuochai',
    bdsSettings
  );
  assert.strictEqual(sanRes.removedPhones.length, 1);
  assert.ok(!sanRes.text.includes('0966111222'));
  assert.ok(sanRes.text.includes('LH 0900.111.222 Minh'));
  assert.ok(sanRes.text.includes('#phuochai'));

  const { scrubLeakedForeignPhonesOnStartup } = require('../src/server');
  const tmpScrubDb = path.join(os.tmpdir(), `fb_scrub_test_${Date.now()}.db`);
  db.initDb(tmpScrubDb);
  db.setSettings({ contact_replacement: 'LH 0900.111.222 Minh', strip_phone_and_names: 'Lan' });
  const scAcc = db.createAccount({ name: 'Scrub Acc', role: 'both' });
  const scSrc = db.createSource({ name: 'Scrub Src', url: 'https://facebook.com/s' });
  const scDest = db.createDestination({ name: 'Scrub Dest', type: 'profile', url: '', account_id: scAcc.id });
  const scLeaked = db.createPost({
    source_id: scSrc.id,
    external_key: 'scrub_leaked_1',
    original_text: 'Bán đất 100m2\nLH 0966111222',
    edited_text: 'Bán đất 100m2\nLiên hệ:0966111222 xem đất làm\nviệc chủ giá tốt\nLH 0900.111.222 Minh',
  });
  const scClean = db.createPost({
    source_id: scSrc.id,
    external_key: 'scrub_clean_1',
    original_text: 'Bán đất 200m2',
    edited_text: 'Bán đất 200m2\nLH 0900.111.222 Minh',
  });
  const scJob = db.createOrGetJob({
    post_id: scLeaked.id,
    destination_id: scDest.id,
    final_text: 'Bán đất 100m2\nLH 0966111222\nLH 0900.111.222 Minh',
  });
  const scrubOut = scrubLeakedForeignPhonesOnStartup();
  assert.strictEqual(scrubOut.cleanedPosts, 1);
  assert.strictEqual(scrubOut.cleanedJobs, 1);
  assert.ok(!db.getPostById(scLeaked.id).edited_text.includes('0966111222'));
  assert.strictEqual(db.getPostById(scClean.id).edited_text, 'Bán đất 200m2\nLH 0900.111.222 Minh');
  assert.ok(!db.getJobById(scJob.id).final_text.includes('0966111222'));
  db.closeDb();
  fs.rmSync(tmpScrubDb, { force: true });

  console.log('   OK: Rewriter passed.');

  console.log('3. Testing human.js Bezier & real Playwright interaction...');
  const pts = human.generateBezierPoints(10, 10, 300, 220, 15);
  assert.strictEqual(pts.length, 15);

  let browser;
  try {
    browser = await chromium.launch({ headless: true, channel: 'chrome' });
  } catch {
    browser = await chromium.launch({ headless: true });
  }
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.setContent(`
      <html><body>
        <button id="open-btn" style="padding:12px 20px;">Tạo bài viết</button>
        <div id="editor" contenteditable="true" style="width:300px;height:100px;border:1px solid #ccc;margin-top:20px;"></div>
        <input id="file-up" type="file" />
        <div id="clicked" style="display:none;">YES</div>
        <script>
          document.getElementById('open-btn').addEventListener('click', () => {
            document.getElementById('clicked').style.display = 'block';
          });
        </script>
      </body></html>
    `);

    await human.attachVisualCursor(page);
    const hasCursor = await page.locator('#__fb_repost_cursor').count();
    assert.strictEqual(hasCursor, 1);
    await human.humanWander(page, 600, 'fast');

    await human.humanClick(page, page.locator('#open-btn'), { speed: 'fast' });
    const clickedText = await page.locator('#clicked').textContent();
    assert.strictEqual(clickedText, 'YES');

    await human.humanClick(page, page.locator('#editor'), { speed: 'fast' });
    await human.humanType(page, 'Xin chào Việt Nam!\nDòng thứ 2', 'fast');
    const editorText = await page.locator('#editor').innerText();
    assert.ok(editorText.includes('Xin chào Việt Nam!'));
    assert.ok(editorText.includes('Dòng thứ 2'));

    const dummyImg = path.join(os.tmpdir(), 'dummy_upload.txt');
    fs.writeFileSync(dummyImg, 'test');
    await page.locator('#file-up').setInputFiles(dummyImg);
    const filesLen = await page.locator('#file-up').evaluate((el) => el.files.length);
    assert.strictEqual(filesLen, 1);
    try { fs.unlinkSync(dummyImg); } catch {}

    await page.setContent(`
      <html><body>
        <div role="button" id="cta-msg" aria-label="Nhận tin nhắn" style="width:158px;height:94px;background-color:rgba(0,0,0,0);">
          <div id="cta-msg-inner" style="width:100%;height:100%;background-color:rgb(226,229,233);">Nhận tin nhắn</div>
        </div>
        <div role="button" id="cta-wa" aria-label="Nhận tin nhắn WhatsApp" style="width:158px;height:94px;background-color:rgba(0,0,0,0);">
          <div style="width:100%;height:100%;background-color:rgb(255,255,255);">Nhận tin nhắn WhatsApp</div>
        </div>
        <div role="button" id="cta-call" aria-label="Nhận cuộc gọi" style="width:158px;height:94px;background-color:rgba(0,0,0,0);">
          <div style="width:100%;height:100%;background-color:rgb(255,255,255);">Nhận cuộc gọi</div>
        </div>
        <div role="button" id="share-btn" aria-disabled="true" style="width:200px;height:40px;">Chia sẻ lên nhóm</div>
        <script>
          document.getElementById('cta-msg').addEventListener('click', () => {
            document.getElementById('cta-msg-inner').style.backgroundColor = 'rgb(255, 255, 255)';
            document.getElementById('share-btn').removeAttribute('aria-disabled');
          });
        </script>
      </body></html>
    `);
    const ctaRes = await poster.disableConflictingCtaTiles(
      page,
      page.locator('#share-btn'),
      { speed: 'fast', actionDelayMs: 300, wander: false }
    );
    assert.strictEqual(ctaRes.unlocked, true);
    assert.ok(ctaRes.disabledLabels.includes('Nhận tin nhắn'));

    await page.setContent(`
      <html><body>
        <div role="button" id="open-share">Chia sẻ lên nhóm</div>
        <div id="grp-scroller" style="height:120px;overflow-y:auto;border:1px solid #ccc;display:none;">
          <div role="button" style="height:50px;"><input type="checkbox" /> NHÀ ĐẤT VŨNG TÀU</div>
          <div role="button" style="height:50px;"><input type="checkbox" /> MUA BÁN BẤT ĐỘNG SẢN BÀ RỊA VŨNG TÀU ✓</div>
          <div role="button" style="height:50px;"><input type="checkbox" /> MUA BÁN BẤT ĐỘNG SẢN BÀ RỊA VŨNG TÀU ✓⃝</div>
          <div role="button" style="height:50px;"><input type="checkbox" /> Nhóm khác</div>
          <div role="button" style="height:50px;"><input type="checkbox" /> Nhà đất Bà Rịa Vũng Tàu</div>
        </div>
        <div role="button" aria-label="Xong" id="done-share">Xong</div>
        <script>
          document.getElementById('open-share').addEventListener('click', () => {
            document.getElementById('grp-scroller').style.display = 'block';
          });
          document.querySelectorAll('#grp-scroller div[role="button"]').forEach(row => {
            row.addEventListener('click', (e) => {
              if (e.target.tagName !== 'INPUT') {
                const cb = row.querySelector('input[type="checkbox"]');
                cb.checked = !cb.checked;
              }
            });
          });
        </script>
      </body></html>
    `);
    const picked = await poster.selectShareGroups(
      page,
      [
        'NHÀ ĐẤT VŨNG TÀU',
        'MUA BÁN BẤT ĐỘNG SẢN BÀ RỊA VŨNG TÀU ✓',
        'MUA BÁN BẤT ĐỘNG SẢN BÀ RỊA VŨNG TÀU ✓⃝',
        'Nhà đất Bà Rịa Vũng Tàu',
      ],
      'fast',
      300,
      false
    );
    assert.strictEqual(picked.length, 4);

    // Test retry khi "Get messages" tự bật trễ đúng lúc bấm "Share to groups"
    await page.setContent(`
      <html><body>
        <div role="button" id="cta-en-msg" aria-label="Get messages" style="width:158px;height:94px;background-color:rgba(0,0,0,0);">
          <div id="cta-en-msg-inner" style="width:100%;height:100%;background-color:rgb(255,255,255);">Get messages</div>
        </div>
        <div role="button" id="open-share-en" style="width:200px;height:40px;">Share to groups</div>
        <div id="grp-scroller-en" style="height:120px;overflow-y:auto;border:1px solid #ccc;display:none;">
          <div role="button" style="height:50px;"><input type="checkbox" /> NHÀ ĐẤT VŨNG TÀU</div>
        </div>
        <div role="button" aria-label="Done" id="done-share-en">Done</div>
        <script>
          let shareClicks = 0;
          document.getElementById('cta-en-msg').addEventListener('click', () => {
            document.getElementById('cta-en-msg-inner').style.backgroundColor = 'rgb(226, 229, 233)';
            // Toggle off when clicked while shaded
            if (shareClicks === 1) {
              document.getElementById('cta-en-msg-inner').style.backgroundColor = 'rgb(255, 255, 255)';
              document.getElementById('open-share-en').removeAttribute('aria-disabled');
            }
          });
          document.getElementById('open-share-en').addEventListener('click', () => {
            shareClicks++;
            if (shareClicks === 1) {
              // Simulate Facebook late-enabling "Get messages" right on 1st click
              document.getElementById('cta-en-msg-inner').style.backgroundColor = 'rgb(226, 229, 233)';
              document.getElementById('open-share-en').setAttribute('aria-disabled', 'true');
            } else {
              document.getElementById('grp-scroller-en').style.display = 'block';
            }
          });
          document.querySelectorAll('#grp-scroller-en div[role="button"]').forEach(row => {
            row.addEventListener('click', (e) => {
              if (e.target.tagName !== 'INPUT') {
                const cb = row.querySelector('input[type="checkbox"]');
                cb.checked = !cb.checked;
              }
            });
          });
        </script>
      </body></html>
    `);
    const pickedRetry = await poster.selectShareGroups(
      page,
      ['NHÀ ĐẤT VŨNG TÀU'],
      'fast',
      200,
      false
    );
    assert.deepStrictEqual(pickedRetry, ['NHÀ ĐẤT VŨNG TÀU']);
  } finally {
    await browser.close();
  }
  console.log('   OK: human.js & Playwright interaction passed.');

  console.log('4. Testing multi-task scheduler (parallel_by_account & sequential)...');
  const tmpSchedDb = path.join(os.tmpdir(), `fb_sched_test_${Date.now()}.db`);
  db.initDb(tmpSchedDb);
  db.setSettings({ task_concurrency_mode: 'parallel_by_account', max_parallel_accounts: '2' });

  const events = [];
  const t1 = scheduler.enqueueTask({
    type: 'test',
    label: 'Acc1-A',
    accountId: 1,
    fn: async () => {
      events.push('start:1A');
      await new Promise((r) => setTimeout(r, 120));
      events.push('end:1A');
    },
  });
  const t2 = scheduler.enqueueTask({
    type: 'test',
    label: 'Acc1-B',
    accountId: 1,
    fn: async () => {
      events.push('start:1B');
      await new Promise((r) => setTimeout(r, 40));
      events.push('end:1B');
    },
  });
  const t3 = scheduler.enqueueTask({
    type: 'test',
    label: 'Acc2-A',
    accountId: 2,
    fn: async () => {
      events.push('start:2A');
      await new Promise((r) => setTimeout(r, 60));
      events.push('end:2A');
    },
  });
  await Promise.all([t1.promise, t2.promise, t3.promise]);
  assert.ok(events.indexOf('start:2A') < events.indexOf('end:1A'), 'Different accounts should run in parallel');
  assert.ok(events.indexOf('end:1A') < events.indexOf('start:1B'), 'Same account tasks should run sequentially');

  db.setSettings({ task_concurrency_mode: 'sequential', max_parallel_accounts: '2' });
  const seqEvents = [];
  const s1 = scheduler.enqueueTask({
    type: 'test',
    label: 'Seq1',
    accountId: 1,
    fn: async () => {
      seqEvents.push('start:s1');
      await new Promise((r) => setTimeout(r, 70));
      seqEvents.push('end:s1');
    },
  });
  const s2 = scheduler.enqueueTask({
    type: 'test',
    label: 'Seq2',
    accountId: 2,
    fn: async () => {
      seqEvents.push('start:s2');
      await new Promise((r) => setTimeout(r, 30));
      seqEvents.push('end:s2');
    },
  });
  const s3 = scheduler.enqueueTask({
    type: 'test',
    label: 'Seq3',
    accountId: 3,
    fn: async () => {
      seqEvents.push('start:s3');
    },
  });
  assert.strictEqual(scheduler.stopTask(s3.task.id), true);
  await Promise.all([s1.promise, s2.promise, s3.promise]);
  assert.ok(seqEvents.indexOf('end:s1') < seqEvents.indexOf('start:s2'), 'Sequential mode should chain tasks');
  assert.strictEqual(seqEvents.includes('start:s3'), false, 'Cancelled queued task should not run');

  db.closeDb();
  try { fs.unlinkSync(tmpSchedDb); } catch {}
  console.log('   OK: Multi-task scheduler passed.');

  console.log('5. Testing 6 reliability mechanisms & checkpoint guard...');
  const tmpRelDb = path.join(os.tmpdir(), `fb_rel_test_${Date.now()}.db`);
  db.initDb(tmpRelDb);

  // Duplicate prevention (#6)
  const d1 = scheduler.enqueueTask({
    taskKey: 'dup_key_1',
    type: 'test',
    label: 'Dup 1',
    accountId: 99,
    fn: async () => new Promise((r) => setTimeout(r, 80)),
  });
  const d2 = scheduler.enqueueTask({
    taskKey: 'dup_key_1',
    type: 'test',
    label: 'Dup 2',
    accountId: 99,
    fn: async () => {},
  });
  assert.strictEqual(d1.duplicate, false);
  assert.strictEqual(d2.duplicate, true);
  await d1.promise;

  // Smart pause & resume (#5)
  db.setSettings({ task_concurrency_mode: 'sequential' });
  let resumedRan = false;
  const blocker = scheduler.enqueueTask({
    type: 'test',
    label: 'Blocker',
    accountId: 98,
    fn: async () => new Promise((r) => setTimeout(r, 80)),
  });
  const pausable = scheduler.enqueueTask({
    type: 'test',
    label: 'Pausable',
    accountId: 98,
    fn: async () => {
      resumedRan = true;
    },
  });
  assert.strictEqual(scheduler.pauseTask(pausable.task.id), true);
  await blocker.promise;
  assert.strictEqual(resumedRan, false, 'Paused task should wait until resumed');
  scheduler.resumeTask(pausable.task.id);
  await pausable.promise;
  assert.strictEqual(resumedRan, true, 'Resumed task should run');

  // Crash recovery (#3) + Auth failure detector
  const recRun = db.createTaskRun({
    task_key: 'rec_1',
    type: 'queue_run',
    label: 'Recovered Queue',
    account_id: 97,
    payload: { jobIds: [9999] },
    status: 'running',
  });
  const rrRun = db.createTaskRun({
    task_key: 'rr_1',
    type: 'round_robin',
    label: 'Recovered Round Robin',
    account_id: null,
    payload: { destIds: [1, 2], jobIds: [9997] },
    status: 'running',
  });
  const authRun = db.createTaskRun({
    task_key: 'auth_1',
    type: 'queue_run',
    label: 'Auth Paused Queue',
    account_id: 96,
    payload: { jobIds: [9998] },
    status: 'paused_auth',
  });
  const recRes = scheduler.recoverInterruptedTasks({ autoPump: false });
  assert.strictEqual(recRes.recoveredCount, 2);
  assert.strictEqual(recRes.pausedCount, 1);
  assert.strictEqual(db.getTaskRunById(recRun.id).status, 'queued');
  assert.strictEqual(db.getTaskRunById(rrRun.id).status, 'queued');
  assert.strictEqual(db.getTaskRunById(authRun.id).status, 'paused_auth');
  assert.strictEqual(scheduler.isAuthFailure({ status: 'paused_checkpoint' }), true);
  assert.strictEqual(scheduler.isAuthFailure({ message: 'Tài khoản gặp checkpoint' }), true);
  assert.strictEqual(scheduler.isAuthFailure({ message: 'Timeout 30000ms exceeded' }), false);

  scheduler.stopTask(recRun.id);
  scheduler.stopTask(rrRun.id);
  scheduler.stopTask(authRun.id);
  db.closeDb();
  try { fs.unlinkSync(tmpRelDb); } catch {}
  console.log('   OK: 6 reliability mechanisms & checkpoint guard passed.');

  console.log('6. Testing image watermark / logo / phone OCR detector...');
  assert.strictEqual(
    imageFilter.detectWatermarkFromText('183.18 DemoLand 0911222333', {
      contact_replacement: 'LH 0900.111.222 Minh',
    }).flagged,
    true
  );
  assert.strictEqual(
    imageFilter.detectWatermarkFromText('Liên hệ 0912.345.678', {
      contact_replacement: 'LH 0900.111.222 Minh',
    }).flagged,
    true
  );
  assert.strictEqual(
    imageFilter.detectWatermarkFromText('LH 0900.111.222 Minh', {
      contact_replacement: 'LH 0900.111.222 Minh',
    }).flagged,
    false
  );
  assert.strictEqual(
    imageFilter.detectWatermarkFromText(
      'CONG HOA XA HOI GIAY CHUNG NHAN QUYEN SU DUNG DAT 0922333444',
      { contact_replacement: 'LH 0900.111.222 Minh' }
    ).flagged,
    false
  );
  const sampleWmImg = path.join(os.tmpdir(), 'demo_user_nonexistent_wm.jpg');
  if (fs.existsSync(sampleWmImg)) {
    const wmScan = await imageFilter.scanImagesForWatermarks([sampleWmImg], {
      contact_replacement: 'LH 0900.111.222 Minh',
    });
    assert.strictEqual(wmScan.hasWatermark, true);
  }
  console.log('   OK: Image watermark detector passed.');

  console.log('7. Testing portable path normalization (db.normalizePortablePaths)...');
  assert.strictEqual(
    db.portableBasename('E:\\Tool đăng bài\\data\\profiles\\acc_demo'),
    'acc_demo'
  );
  assert.strictEqual(
    db.portableBasename('/Users/mac/Desktop/FB_Repost_Studio/data/profiles/acc_mac/'),
    'acc_mac'
  );
  const tmpPortDb = path.join(os.tmpdir(), `fb_portable_test_${Date.now()}.db`);
  db.initDb(tmpPortDb);
  const portAcc = db.createAccount({
    name: 'Portable Demo',
  });
  db.getDb()
    .prepare('UPDATE accounts SET profile_dir = ? WHERE id = ?')
    .run('X:\\MayCu\\Tool\\data\\profiles\\acc_demo', portAcc.id);
  const portSrc = db.createSource({ name: 'SrcPort', url: 'https://facebook.com/p' });
  const portPost = db.createPost({
    source_id: portSrc.id,
    external_key: 'port_1',
    original_text: 'Bán đất Phước Hải 100m2',
    edited_text: 'Bán đất Phước Hải 100m2',
    images_json: JSON.stringify([
      { file: 'post_1/img_1.jpg', path: 'X:\\MayCu\\Tool\\data\\media\\post_1\\img_1.jpg' },
    ]),
  });
  const normRes = db.normalizePortablePaths();
  assert.strictEqual(normRes.updatedAccounts, 1);
  assert.strictEqual(normRes.updatedPosts, 1);
  const updatedAcc = db.getAccountById(portAcc.id);
  assert.strictEqual(updatedAcc.profile_dir, path.join(db.PROFILES_DIR, 'acc_demo'));
  const updatedPost = db.getPostById(portPost.id);
  const parsedImgs = JSON.parse(updatedPost.images_json);
  assert.strictEqual(parsedImgs[0].path, path.join(db.MEDIA_DIR, 'post_1/img_1.jpg'));

  // Bảo vệ: không ghi đè đường dẫn ảnh đang tồn tại bằng đường dẫn không tồn tại
  const tmpExtImg = path.join(os.tmpdir(), `ext_img_${Date.now()}.jpg`);
  fs.writeFileSync(tmpExtImg, 'dummy');
  const extPost = db.createPost({
    source_id: portSrc.id,
    external_key: 'port_ext_1',
    original_text: 'Bán đất Phước Hải 200m2',
    edited_text: 'Bán đất Phước Hải 200m2',
    images_json: JSON.stringify([{ file: 'anh_01.jpg', path: tmpExtImg }]),
  });
  db.normalizePortablePaths();
  const extUpdated = JSON.parse(db.getPostById(extPost.id).images_json);
  assert.strictEqual(extUpdated[0].path, tmpExtImg);
  fs.rmSync(tmpExtImg, { force: true });

  console.log('8. Testing group member count parser & account groups_json...');
  const browserManager = require('../src/browserManager');
  assert.strictEqual(browserManager.parseMemberCountText('12,5K thành viên').count, 12500);
  assert.strictEqual(browserManager.parseMemberCountText('1,2 triệu thành viên').count, 1200000);
  assert.strictEqual(browserManager.parseMemberCountText('8.500 thành viên').count, 8500);
  assert.strictEqual(browserManager.parseMemberCountText('450 thành viên').count, 450);
  assert.strictEqual(browserManager.parseMemberCountText('12.5K members').count, 12500);
  assert.strictEqual(browserManager.parseMemberCountText('1.2M members').count, 1200000);
  assert.strictEqual(browserManager.parseMemberCountText('8,500 members').count, 8500);
  db.updateAccount(portAcc.id, {
    groups_json: JSON.stringify([{ name: 'NHÀ ĐẤT VŨNG TÀU', url: 'https://www.facebook.com/groups/1/', member_count: 12500, member_count_text: '12.500 thành viên' }]),
    groups_scanned_at: '2026-12-22T00:00:00.000Z',
  });
  const accWithGroups = db.getAccountById(portAcc.id);
  assert.strictEqual(accWithGroups.scanned_groups.length, 1);
  assert.strictEqual(accWithGroups.scanned_groups[0].member_count, 12500);
  console.log('   OK: Group member count parser & account groups_json passed.');

  const updater = require('../src/updater');
  const localVer = updater.getLocalVersion();
  assert.strictEqual(typeof localVer.shortSha, 'string');

  console.log('9. Testing smart BĐS property duplicate detector (deduper)...');
  const deduper = require('../src/deduper');
  const dupClusterTest = deduper.findDuplicateClusters([
    {
      id: 300,
      is_saved: 1,
      status: 'posted',
      images_json: '["a.jpg","b.jpg","c.jpg"]',
      original_text:
        'Đất gần biển Phước Hải, Khu dân cư đông (Xã Phước Hải)\nDiện tích: 421m2 _ 10m x 39m _ nở hậu 11m _ sẵn 80m2 thổ cư\nGiá 2tỷ4',
    },
    {
      id: 200,
      is_saved: 1,
      status: 'pending',
      images_json: '["a.jpg"]',
      original_text:
        'PHƯỚC HỘI - LONG ĐẤT - BRVT; về biển Phước Hải chỉ 4km\nDT 421.8m2 -10m x 39m nở hậu 11m sẵn 80tc\nGiá 2tỷ400 TL',
    },
    {
      id: 100,
      is_saved: 1,
      status: 'pending',
      images_json: '["a.jpg"]',
      original_text:
        'MẶT TIỀN CÁCH MẠNG THÁNG TÁM - TT ĐẤT ĐỎ\nDT 722m2 - 10x70m nở hậu 11m - quy hoạch đất ở',
    },
    {
      id: 101,
      is_saved: 1,
      status: 'pending',
      images_json: '["a.jpg"]',
      original_text:
        'MẶT TIỀN CÁCH MẠNG THÁNG TÁM - TT ĐẤT ĐỎ\nDT 654m2 - 10x65m - quy hoạch đất ở',
    },
    {
      id: 102,
      is_saved: 1,
      status: 'pending',
      images_json: '["a.jpg"]',
      original_text:
        'ĐƯỜNG TRẦN VĂN MẦU - TÁI ĐỊNH CƯ PHƯỚC HẢI\nDT 160m2 - 8x20m full thổ cư',
    },
    {
      id: 103,
      is_saved: 1,
      status: 'pending',
      images_json: '["a.jpg"]',
      original_text:
        'ĐƯỜNG LẠC LONG QUÂN - TÁI ĐỊNH CƯ PHƯỚC HẢI\nDT 160m2 - 8x20m full thổ cư',
    },
  ]);
  assert.strictEqual(dupClusterTest.clusterCount, 1);
  assert.strictEqual(dupClusterTest.clusters[0].keeper.id, 300);
  assert.strictEqual(dupClusterTest.clusters[0].duplicates[0].id, 200);
  console.log('   OK: Smart BĐS duplicate detector passed.');

  const cleanedMd = rewriter.stripMarkdownForFacebook(
    '### **BÁN ĐẤT**\n* **Diện tích**: 100m2\n#phuochai'
  );
  assert.strictEqual(cleanedMd, 'BÁN ĐẤT\n• Diện tích: 100m2\n#phuochai');

  const dSrc = db.createSource({ name: 'SrcDate', url: 'https://facebook.com/p' });
  const dHash = db.buildContentHash('Bán đất Phước Hải 100m2');
  db.createPost({
    source_id: dSrc.id,
    external_key: 'post_key_1',
    original_text: 'Bán đất Phước Hải 100m2',
    edited_text: 'Bán đất Phước Hải 100m2',
    post_date: '2026-12-12',
  });
  assert.strictEqual(
    Boolean(db.getPostByKeyOrHashOnDate('post_key_1', dHash, '2026-12-27')),
    false
  );
  assert.strictEqual(
    Boolean(db.getPostByKeyOrHashOnDate('post_key_1', dHash, '2026-12-12')),
    true
  );

  db.closeDb();
  fs.rmSync(tmpPortDb, { force: true });
  console.log('   OK: Portable path normalization passed.');

  console.log('10. Testing Daily Video Scheduler (videoImporter, videoPoster, slot assignment)...');
  assert.deepStrictEqual(db.parseTimeSlots('20:00, 11:30, 11:30, bad'), ['11:30', '20:00']);

  const tmpVidDb = path.join(os.tmpdir(), `fb_video_test_${Date.now()}.db`);
  const tmpVidDir = path.join(os.tmpdir(), `fb_video_dir_${Date.now()}`);
  fs.mkdirSync(tmpVidDir, { recursive: true });
  fs.writeFileSync(path.join(tmpVidDir, 'vid_1.mp4'), 'dummy mp4 1');
  fs.writeFileSync(path.join(tmpVidDir, 'vid_1.jpg'), 'dummy jpg 1');
  fs.writeFileSync(path.join(tmpVidDir, 'vid_1.txt'), 'Lô đất đẹp Phước Hải #bds');
  fs.writeFileSync(path.join(tmpVidDir, 'vid_2.mp4'), 'dummy mp4 2');
  fs.writeFileSync(path.join(tmpVidDir, 'vid_3.mov'), 'dummy mov 3');
  fs.writeFileSync(path.join(tmpVidDir, 'note.txt'), 'ignored');

  db.initDb(tmpVidDb);
  const vidAcc = db.createAccount({ name: 'Video Acc', role: 'both' });
  const videoImporter = require('../src/videoImporter');
  const videoPoster = require('../src/videoPoster');

  const scan1 = videoImporter.scanVideoFolder(tmpVidDir, {
    accountId: vidAcc.id,
    slots: ['11:30', '20:00'],
    startDate: new Date(2026, 11, 30, 8, 0, 0).toISOString(),
    defaultHashtags: '#phuochai',
  });
  assert.strictEqual(scan1.importedCount, 3);
  assert.strictEqual(scan1.skippedCount, 0);
  assert.strictEqual(scan1.items[0].caption, 'Lô đất đẹp Phước Hải #bds');
  assert.ok(scan1.items[0].thumbnail_path.endsWith('vid_1.jpg'));
  assert.strictEqual(scan1.items[0].has_thumbnail, true);
  assert.ok(scan1.items[1].caption.includes('#phuochai'));

  const vd0 = new Date(scan1.items[0].scheduled_at);
  const vd1 = new Date(scan1.items[1].scheduled_at);
  const vd2 = new Date(scan1.items[2].scheduled_at);
  assert.strictEqual(`${vd0.getHours()}:${String(vd0.getMinutes()).padStart(2, '0')}`, '11:30');
  assert.strictEqual(`${vd1.getHours()}:${String(vd1.getMinutes()).padStart(2, '0')}`, '20:00');
  assert.strictEqual(`${vd2.getHours()}:${String(vd2.getMinutes()).padStart(2, '0')}`, '11:30');
  assert.strictEqual(vd2.getDate(), vd0.getDate() + 1);

  const scan2 = videoImporter.scanVideoFolder(tmpVidDir, { accountId: vidAcc.id });
  assert.strictEqual(scan2.importedCount, 0);
  assert.strictEqual(scan2.skippedCount, 3);

  const dueNow = db.getDueVideoItems(new Date(2026, 11, 30, 12, 0, 0).toISOString());
  assert.strictEqual(dueNow.length, 1);
  assert.strictEqual(dueNow[0].id, scan1.items[0].id);

  const videoVariant = require('../src/videoVariant');
  const ffmpegBin = videoVariant.resolveFfmpegPath();
  assert.ok(ffmpegBin, 'ffmpeg-static should resolve');
  const { execFileSync } = require('child_process');
  const realMp4 = path.join(tmpVidDir, 'real_test.mp4');
  execFileSync(
    ffmpegBin,
    ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', realMp4],
    { stdio: 'ignore' }
  );
  const vRes = await videoVariant.createUniqueVideoVariant(realMp4, {
    variantTag: 'smoke',
    outputDir: tmpVidDir,
  });
  assert.ok(fs.existsSync(vRes.outputPath));
  assert.ok(vRes.sizeBytes > 0);
  assert.notStrictEqual(vRes.variantMd5, vRes.originalMd5);

  const rwCap = await videoVariant.rewriteVideoCaption('Bán đất Phước Hải 100m2\n#phuochai', {
    mode: 'spintax',
    settings: bdsSettings,
  });
  assert.ok(rwCap.includes('Phước Hải'));

  const vidAcc2 = db.createAccount({ name: 'Video Acc 2', role: 'both' });
  const spreadItem = db.createVideoItem({
    account_id: vidAcc2.id,
    title: 'Spread copy',
    caption: rwCap,
    file_path: realMp4,
    source_video_id: scan1.items[0].id,
    needs_variant: 1,
  });
  assert.strictEqual(db.getVideoVariantForAccount(scan1.items[0].id, vidAcc2.id).id, spreadItem.id);

  const page2Copy = db.createVideoItem({
    account_id: vidAcc.id,
    title: 'Page 2 copy',
    caption: rwCap,
    file_path: realMp4,
    source_video_id: scan1.items[0].id,
    target_page_url: 'https://www.facebook.com/page2',
    fb_page_urls: ['https://www.facebook.com/page2'],
    post_fb_profile: 0,
    post_tiktok: 0,
    post_youtube: 0,
    needs_variant: 1,
  });
  const page3Copy = db.createVideoItem({
    account_id: vidAcc.id,
    title: 'Page 3 copy',
    caption: rwCap,
    file_path: realMp4,
    source_video_id: scan1.items[0].id,
    target_page_url: 'https://www.facebook.com/page3',
    fb_page_urls: ['https://www.facebook.com/page3'],
    post_fb_profile: 0,
    post_tiktok: 0,
    post_youtube: 0,
    needs_variant: 1,
  });
  assert.strictEqual(
    db.normalizeFbPageUrl('http://facebook.com/bds.phuoc.hai.brvt/'),
    'https://www.facebook.com/bds.phuoc.hai.brvt'
  );
  assert.strictEqual(
    db.getVideoVariantForAccount(scan1.items[0].id, vidAcc.id, 'https://www.facebook.com/page2').id,
    page2Copy.id
  );
  assert.strictEqual(
    db.getVideoVariantForAccount(scan1.items[0].id, vidAcc.id, 'https://www.facebook.com/page3').id,
    page3Copy.id
  );
  let dupSpreadCaught = false;
  try {
    db.createVideoItem({
      account_id: vidAcc.id,
      title: 'Page 2 dup',
      caption: rwCap,
      file_path: realMp4,
      source_video_id: scan1.items[0].id,
      target_page_url: 'https://www.facebook.com/page2',
    });
  } catch {
    dupSpreadCaught = true;
  }
  assert.strictEqual(dupSpreadCaught, true, 'Duplicate spread row should be rejected by unique index');

  let vidBrowser;
  try {
    vidBrowser = await chromium.launch({ headless: true, channel: 'chrome' });
  } catch {
    vidBrowser = await chromium.launch({ headless: true });
  }
  try {
    const vPage = await vidBrowser.newPage({ viewport: { width: 800, height: 600 } });
    await vPage.setContent('<html><body><div id="captcha-verify-image"></div></body></html>');
    assert.strictEqual(await videoPoster.detectTikTokAuthState(vPage), 'captcha');

    await vPage.setContent('<html><body><button>Log in</button></body></html>');
    assert.strictEqual(await videoPoster.detectTikTokAuthState(vPage), 'not_logged_in');

    const dummyMp4 = path.join(tmpVidDir, 'vid_1.mp4');
    const dummyThumb = path.join(tmpVidDir, 'vid_1.jpg');
    await vPage.setContent(`
      <html><body>
        <input type="file" />
        <div class="public-DraftEditor-content" contenteditable="true" style="width:300px;height:80px;border:1px solid #ccc;"></div>
        <button data-e2e="edit_cover_button">Chỉnh sửa ảnh bìa</button>
        <input type="file" accept="image/*" id="tt-cover-up" />
        <button data-e2e="post_video_button">Đăng</button>
      </body></html>
    `);
    assert.strictEqual(await videoPoster.detectTikTokAuthState(vPage), 'logged_in');
    const ttDry = await videoPoster.publishToTikTok(vPage, {
      filePath: dummyMp4,
      caption: 'Test TikTok caption #bds',
      thumbnailPath: dummyThumb,
      speed: 'fast',
      dryRun: true,
      skipNavigate: true,
    });
    assert.strictEqual(ttDry.ok, true);
    assert.strictEqual(ttDry.dryRun, true);
    assert.strictEqual(await vPage.locator('#tt-cover-up').evaluate((el) => el.files.length), 1);

    await vPage.setContent(`
      <html><body>
        <input type="file" accept="video/*" />
        <div id="wiz-step1">
          <div role="button" aria-label="Tiếp" aria-disabled="true" id="btn-next-1">Tiếp</div>
        </div>
        <div id="wiz-step2" style="display:none;">
          <div role="button" aria-label="Tiếp" id="btn-next-2">Tiếp</div>
        </div>
        <div id="wiz-step3" style="display:none;">
          <div role="textbox" contenteditable="true" style="width:300px;height:80px;border:1px solid #ccc;"></div>
          <div role="button">Chỉnh sửa ảnh bìa</div>
          <input type="file" accept="image/*" id="fb-thumb-up" />
          <div role="button" aria-label="Đăng thước phim">Đăng thước phim</div>
        </div>
        <script>
          setTimeout(() => document.getElementById('btn-next-1').removeAttribute('aria-disabled'), 400);
          document.getElementById('btn-next-1').addEventListener('click', () => {
            document.getElementById('wiz-step1').style.display = 'none';
            document.getElementById('wiz-step2').style.display = 'block';
          });
          document.getElementById('btn-next-2').addEventListener('click', () => {
            document.getElementById('wiz-step2').style.display = 'none';
            document.getElementById('wiz-step3').style.display = 'block';
          });
        </script>
      </body></html>
    `);
    const fbDry = await videoPoster.publishToFacebookReels(vPage, {
      filePath: dummyMp4,
      caption: 'Test FB Reels caption #bds',
      thumbnailPath: dummyThumb,
      speed: 'fast',
      dryRun: true,
      skipNavigate: true,
    });
    assert.strictEqual(fbDry.ok, true);
    assert.strictEqual(fbDry.dryRun, true);
    assert.strictEqual(await vPage.locator('#fb-thumb-up').evaluate((el) => el.files.length), 1);

    const ytMetaShort = videoPoster.buildYouTubeMeta('Đất đẹp Phước Hải 100m2\nGiá 1 tỷ 5');
    assert.ok(ytMetaShort.title.includes('#Shorts'));
    assert.ok(ytMetaShort.title.length <= 100);
    assert.ok(ytMetaShort.description.includes('#Shorts'));

    const ytMetaLong = videoPoster.buildYouTubeMeta('A'.repeat(120));
    assert.ok(ytMetaLong.title.length <= 100);
    assert.ok(ytMetaLong.title.endsWith('#Shorts'));

    await vPage.setContent('<html><body><div id="create-channel-button">Create channel</div></body></html>');
    assert.strictEqual(await videoPoster.detectYouTubeAuthState(vPage), 'no_channel');

    await vPage.setContent(`
      <html><body>
        <input type="file" name="Filedata" />
        <div id="title-textarea"><div id="textbox" contenteditable="true" style="width:300px;height:40px;border:1px solid #ccc;"></div></div>
        <div id="description-textarea"><div id="textbox" contenteditable="true" style="width:300px;height:80px;border:1px solid #ccc;"></div></div>
        <tp-yt-paper-radio-button name="VIDEO_MADE_FOR_KIDS_NOT_MFK">No</tp-yt-paper-radio-button>
        <tp-yt-paper-radio-button name="PRIVATE" id="vis-private">Riêng tư</tp-yt-paper-radio-button>
        <tp-yt-paper-radio-button name="UNLISTED" id="vis-unlisted">Không công khai</tp-yt-paper-radio-button>
        <tp-yt-paper-radio-button name="PUBLIC" id="vis-public">Công khai</tp-yt-paper-radio-button>
        <button id="done-button">Publish</button>
        <script>
          window.__pickedVis = '';
          ['vis-private', 'vis-unlisted', 'vis-public'].forEach(id => {
            document.getElementById(id).addEventListener('click', (e) => {
              window.__pickedVis = e.currentTarget.getAttribute('name');
              e.currentTarget.setAttribute('aria-checked', 'true');
            });
          });
        </script>
      </body></html>
    `);
    assert.strictEqual(await videoPoster.detectYouTubeAuthState(vPage), 'logged_in');
    const ytDry = await videoPoster.publishToYouTube(vPage, {
      filePath: dummyMp4,
      caption: 'Bán đất Phước Hải 100m2\nGiá 1 tỷ 5',
      visibility: 'PUBLIC',
      speed: 'fast',
      dryRun: true,
      skipNavigate: true,
    });
    assert.strictEqual(ytDry.ok, true);
    assert.strictEqual(ytDry.dryRun, true);
    assert.strictEqual(await vPage.evaluate(() => window.__pickedVis), 'PUBLIC');

    await vPage.setContent(`
      <html><body>
        <input type="file" />
        <div class="public-DraftEditor-content" contenteditable="true" style="width:300px;height:80px;border:1px solid #ccc;"></div>
        <button data-e2e="post_video_button" id="tt-post-btn">Đăng</button>
        <div class="TUXModal" id="tt-confirm-modal" style="display:none;">
          <div>Tiếp tục đăng?</div>
          <button id="tt-cancel">Hủy</button>
          <button id="tt-confirm-now">Đăng ngay</button>
        </div>
        <div id="tt-done-msg" style="display:none;">Đã tải video của bạn lên</div>
        <script>
          window.__ttConfirmClicked = false;
          document.getElementById('tt-post-btn').addEventListener('click', () => {
            setTimeout(() => { document.getElementById('tt-confirm-modal').style.display = 'block'; }, 200);
          });
          document.getElementById('tt-confirm-now').addEventListener('click', () => {
            window.__ttConfirmClicked = true;
            document.getElementById('tt-confirm-modal').style.display = 'none';
            document.getElementById('tt-done-msg').style.display = 'block';
          });
        </script>
      </body></html>
    `);
    const ttLiveModal = await videoPoster.publishToTikTok(vPage, {
      filePath: dummyMp4,
      caption: 'Test TikTok modal #bds',
      speed: 'fast',
      dryRun: false,
      skipNavigate: true,
    });
    assert.strictEqual(ttLiveModal.ok, true);
    assert.strictEqual(await vPage.evaluate(() => window.__ttConfirmClicked), true);
  } finally {
    await vidBrowser.close();
  }

  db.closeDb();
  fs.rmSync(tmpVidDb, { force: true });
  fs.rmSync(tmpVidDir, { recursive: true, force: true });
  console.log('   OK: Daily Video Scheduler passed.');

  console.log('ALL SMOKE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
