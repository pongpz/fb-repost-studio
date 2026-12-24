function normalizeNoAccents(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

function cleanBody(text) {
  return normalizeNoAccents(text)
    .replace(/#[\w]+/g, ' ')
    .replace(
      /(?:lh|lien he|zalo|call|sdt|dt)\s*[:.\-]?\s*(?:0|\+?84)[\d\s.\-]{8,13}.*$/gm,
      ' '
    )
    .replace(/\b(?:xem them|see more|an bot|see less)\b/g, ' ')
    .replace(/[^a-z0-9\s.,x*×]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNum(s) {
  const clean = String(s || '').trim();
  if (/^\d{1,2}\.\d{3}$/.test(clean)) return parseFloat(clean.replace('.', ''));
  return parseFloat(clean.replace(',', '.'));
}

function isGenericArea(a) {
  if (!a) return true;
  if (a % 50 === 0 || a % 20 === 0) return true;
  for (const g of [
    80, 100, 120, 150, 160, 200, 250, 300, 320, 400, 500, 600, 1000,
  ]) {
    if (Math.abs(a - g) <= 3) return true;
  }
  return false;
}

function isGenericDim(d) {
  const [a, b] = d;
  const generics = [
    [5, 20],
    [5, 25],
    [5, 30],
    [6, 20],
    [7, 20],
    [8, 20],
    [8, 25],
    [10, 20],
    [10, 25],
    [10, 30],
    [10, 32],
    [10, 40],
    [10, 50],
  ];
  return generics.some(
    ([ga, gb]) => Math.abs(a - ga) <= 0.5 && Math.abs(b - gb) <= 1
  );
}

function detectSubLoc(n) {
  if (/\bloc\s*an\b/.test(n)) return 'loc_an';
  if (/\blong\s*hai\b/.test(n)) return 'long_hai';
  if (/\bphuoc\s*hoi\b/.test(n)) return 'phuoc_hoi';
  if (/\bphuoc\s*hai\b/.test(n)) return 'phuoc_hai';
  if (/\bdat\s*do\b|\blong\s*tan\b|\blang\s*dai\b|\bphuoc\s*long\s*tho\b/.test(n)) {
    return 'dat_do';
  }
  if (/\blong\s*dien\b/.test(n)) return 'long_dien';
  if (/\bxuyen\s*moc\b|\bbung\s*rieng\b|\bbinh\s*chau\b|\bho\s*tram\b/.test(n)) {
    return 'xuyen_moc';
  }
  if (/\bba\s*ria\b/.test(n)) return 'ba_ria';
  if (/\bvung\s*tau\b/.test(n)) return 'vung_tau';
  return 'other';
}

function locCompatible(l1, l2) {
  if (l1 === l2) return true;
  if (
    (l1 === 'phuoc_hoi' && l2 === 'phuoc_hai') ||
    (l1 === 'phuoc_hai' && l2 === 'phuoc_hoi')
  ) {
    return true;
  }
  return false;
}

const STOP_WORDS = new Set([
  'ban', 'dat', 'xa', 'phuoc', 'hai', 'hoi', 'do', 'tp', 'hcm', 'brvt', 'ba',
  'ria', 'vung', 'tau', 'long', 'dien', 'gia', 'ty', 'trieu', 'tl', 'thuong',
  'luong', 'san', 'tho', 'cu', 'duong', 'nhua', 'cach', 'bien', 'chi', 'km',
  'phut', 'khu', 'dan', 'dong', 'so', 'hong', 'rieng', 'ngang', 'no', 'hau',
  'dt', 'dien', 'tich', 'mat', 'tien', 'chinh', 'chu', 'can', 'gap', 're',
  'dep', 'sieu', 'hang', 'ngop', 'lo', 'goc', 'nay', 'la', 'huyen', 'thi',
  'tran', 'gan', 've', 'di', 'full', 'view', 'cho', 'truong', 'hoc', 'nha',
  'vuon', 'cuc', 'rong', 'o', 'quy', 'hoach', 'xay', 'duoc', 'tot', 'nhat',
  'khach', 'ket', 'ha', 'sau', 'thang', 'tai', 'dinh', 'tdc', 'nam', 'bac',
  'tay',
]);

function extractBdsSpecs(text) {
  const n = cleanBody(text);
  const areas = [];
  const tc = [];

  for (const m of n.matchAll(
    /(\d{2,5}(?:[.,]\d{1,3})?)\s*m2\b(?:\s*(tho\s*cu|tc)\b)?/g
  )) {
    const val = parseNum(m[1]);
    if (!Number.isFinite(val) || val < 30 || val > 50000) continue;
    if (m[2]) tc.push(Math.round(val));
    else areas.push(Math.round(val));
  }

  for (const m of n.matchAll(
    /(?:(\d{2,4})\s*(?:m2\s*)?(?:tc|tho\s*cu)|(?:tho\s*cu|tc)\s*(\d{2,4}))\b/g
  )) {
    const v = Number(m[1] || m[2]);
    if (v >= 20 && v <= 5000) tc.push(v);
  }

  const dims = [];
  for (const m of n.matchAll(
    /(\d{1,3}(?:[.,]\d{1,2})?)\s*m?\s*[x*×]\s*(\d{1,3}(?:[.,]\d{1,2})?)\s*m?\b/g
  )) {
    const a = parseNum(m[1]);
    const b = parseNum(m[2]);
    if (a >= 3 && a <= 300 && b >= 5 && b <= 500) {
      dims.push(a <= b ? [a, b] : [b, a]);
    }
  }

  const loc = detectSubLoc(n);
  const tokens = n
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const ws = new Set(tokens);
  const sigWords = new Set(
    tokens.filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w))
  );

  return {
    loc,
    areas: [...new Set(areas)],
    dims,
    tc: [...new Set(tc)],
    ws,
    sigWords,
  };
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

function commonSigCount(a, b) {
  let c = 0;
  for (const w of a) if (b.has(w)) c++;
  return c;
}

function dimsMatch(d1, d2) {
  return Math.abs(d1[0] - d2[0]) <= 0.6 && Math.abs(d1[1] - d2[1]) <= 1.2;
}

function matchDuplicatePair(specA, specB, hashA = '', hashB = '') {
  if (hashA && hashB && hashA === hashB) {
    return { reason: 'Trùng nguyên văn', score: 1 };
  }

  const commonAreas = [];
  for (const a of specA.areas) {
    for (const b of specB.areas) {
      if (Math.abs(a - b) <= 1.5) commonAreas.push(a);
    }
  }
  const hasAreaBoth = specA.areas.length > 0 && specB.areas.length > 0;
  if (hasAreaBoth && commonAreas.length === 0) return null;

  const sim = jaccard(specA.ws, specB.ws);
  if (sim >= 0.68) {
    return { reason: `Nội dung giống ${Math.round(sim * 100)}%`, score: sim };
  }

  if (!locCompatible(specA.loc, specB.loc)) return null;

  const sigCommon = commonSigCount(specA.sigWords, specB.sigWords);
  const sigSim = jaccard(specA.sigWords, specB.sigWords);
  const sameTc = specA.tc.some((t) => specB.tc.includes(t));

  let matchedDimPair = null;
  for (const d1 of specA.dims) {
    for (const d2 of specB.dims) {
      if (dimsMatch(d1, d2)) {
        matchedDimPair = d1;
        break;
      }
    }
    if (matchedDimPair) break;
  }

  if (commonAreas.length > 0 && matchedDimPair) {
    const area = commonAreas[0];
    const generic = isGenericArea(area) || isGenericDim(matchedDimPair);
    if (!generic && (sameTc || sigCommon >= 1 || sim >= 0.22)) {
      return {
        reason: `Trùng lô đất ${area}m2 (${matchedDimPair[0]}x${matchedDimPair[1]}m)`,
        score: 0.92,
      };
    }
    if (generic && sigSim >= 0.5 && sim >= 0.45) {
      return {
        reason: `Trùng lô ${area}m2 (${matchedDimPair[0]}x${matchedDimPair[1]}m) + cùng vị trí`,
        score: 0.88,
      };
    }
  }

  const uniqueArea = commonAreas.find((a) => !isGenericArea(a) && a >= 60);
  if (
    uniqueArea &&
    (sameTc || sigCommon >= 2) &&
    (sigSim >= 0.28 || sim >= 0.4)
  ) {
    return {
      reason: `Trùng diện tích lẻ ${uniqueArea}m2 + cùng khu vực`,
      score: 0.85,
    };
  }

  return null;
}

function getImageCount(post) {
  if (Array.isArray(post.images)) return post.images.length;
  try {
    const arr = JSON.parse(post.images_json || '[]');
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
}

function pickBestKeeperIndex(items) {
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < items.length; i++) {
    const p = items[i].post;
    const score =
      (p.is_saved ? 1000000 : 0) +
      getImageCount(p) * 10000 +
      (Number(p.id) || 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function findDuplicateClusters(posts = []) {
  const enriched = posts.map((p) => ({
    post: p,
    spec: extractBdsSpecs(p.original_text || ''),
  }));

  const visited = new Set();
  const clusters = [];

  for (let i = 0; i < enriched.length; i++) {
    const A = enriched[i];
    if (visited.has(A.post.id)) continue;

    const group = [{ post: A.post, reason: 'Bản giữ lại' }];
    for (let j = i + 1; j < enriched.length; j++) {
      const B = enriched[j];
      if (visited.has(B.post.id)) continue;
      const match = matchDuplicatePair(
        A.spec,
        B.spec,
        A.post.content_hash || '',
        B.post.content_hash || ''
      );
      if (match) {
        group.push({ post: B.post, reason: match.reason });
      }
    }

    if (group.length > 1) {
      for (const item of group) visited.add(item.post.id);
      const keepIdx = pickBestKeeperIndex(group);
      const keeperItem = group[keepIdx];
      const dupItems = group.filter((_, idx) => idx !== keepIdx);

      const formatItem = (it, isKeeper) => ({
        id: it.post.id,
        status: it.post.status,
        is_saved: it.post.is_saved,
        post_date: it.post.post_date || '',
        image_count: getImageCount(it.post),
        snippet: String(it.post.original_text || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 140),
        reason: isKeeper ? 'Bản giữ lại' : it.reason,
      });

      clusters.push({
        keeper: formatItem(keeperItem, true),
        duplicates: dupItems.map((d) => formatItem(d, false)),
      });
    }
  }

  return {
    totalScanned: posts.length,
    clusterCount: clusters.length,
    duplicateCount: clusters.reduce((s, c) => s + c.duplicates.length, 0),
    clusters,
  };
}

function findDuplicateInList(originalText, candidatePosts = [], contentHash = '') {
  const specA = extractBdsSpecs(originalText || '');
  for (const cand of candidatePosts) {
    if (!cand) continue;
    const specB = cand._spec || extractBdsSpecs(cand.original_text || '');
    cand._spec = specB;
    const match = matchDuplicatePair(
      specA,
      specB,
      contentHash,
      cand.content_hash || ''
    );
    if (match) {
      return { post: cand, reason: match.reason, score: match.score };
    }
  }
  return null;
}

module.exports = {
  extractBdsSpecs,
  matchDuplicatePair,
  findDuplicateClusters,
  findDuplicateInList,
};
