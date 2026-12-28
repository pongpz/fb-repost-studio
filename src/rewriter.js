const db = require('./db');

function expandSpintax(text) {
  if (!text) return '';
  let result = String(text);
  let guard = 0;
  const regex = /\{([^{}]+)\}/g;
  while (regex.test(result) && guard < 10) {
    result = result.replace(regex, (_, group) => {
      const options = group.split('|');
      return options[Math.floor(Math.random() * options.length)] || '';
    });
    guard++;
  }
  return result;
}

function normalizeWhitespace(text) {
  return String(text || '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function removeDiacritics(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractNormalizedPhones(str) {
  const out = [];
  const rx = /(?<![\d/])(?:\+?84\s*\(0\)|\+?84|0)(?:[.\-\s\u00a0_]?\d){8,10}(?![\d/])/g;
  for (const m of String(str || '').matchAll(rx)) {
    const raw = m[0];
    if (/^\d{2}[.\-]\d{2}[.\-](?:19|20)\d{2}/.test(raw)) continue;
    let d = raw.replace(/\D/g, '');
    if (d.startsWith('840') && (d.length === 11 || d.length === 12)) {
      d = '0' + d.slice(3);
    } else if (d.startsWith('84') && (d.length === 10 || d.length === 11)) {
      d = '0' + d.slice(2);
    }
    if ((d.length === 10 || d.length === 11) && /^(02|03|05|07|08|09)/.test(d)) {
      out.push({ raw, digits: d, index: m.index, end: m.index + raw.length });
    }
  }
  return out;
}

function buildNamePattern(namesCsv = '') {
  const namesList = String(namesCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const nameAlts = [];
  for (const n of namesList) {
    nameAlts.push(escapeRegex(n.toLowerCase()));
    const plain = removeDiacritics(n.toLowerCase());
    if (plain !== n.toLowerCase()) nameAlts.push(escapeRegex(plain));
  }
  return nameAlts.length > 0 ? nameAlts.join('|') : null;
}

function findForeignPhones(text, settings = {}) {
  const ownerPhones = new Set(
    extractNormalizedPhones(settings.contact_replacement || '').map((p) => p.digits)
  );
  if (ownerPhones.size === 0 && !(settings.strip_phone_and_names || '').trim()) {
    return [];
  }
  return extractNormalizedPhones(text).filter((p) => !ownerPhones.has(p.digits));
}

function scrubRemainingForeignPhones(text, ownerPhones) {
  let out = String(text || '');
  const remaining = extractNormalizedPhones(out).filter((p) => !ownerPhones.has(p.digits));
  if (remaining.length === 0) return out;
  for (let i = remaining.length - 1; i >= 0; i--) {
    const p = remaining[i];
    const prefixStart = Math.max(0, p.index - 24);
    const prefix = out.slice(prefixStart, p.index);
    const cueMatch = prefix.match(
      /(?:\s*[\-–—|,:(]\s*)?(?:\b(?:lh|liên hệ|lien he|zalo|call|sđt|sdt|số điện thoại|so dien thoai|điện thoại|dien thoai|hotline|gọi|goi|alo|ib|inbox|tel|phone|đt|dt)\b\s*[:.]?\s*)$/iu
    );
    const cutStart = cueMatch ? prefixStart + cueMatch.index : p.index;
    out = `${out.slice(0, cutStart)} ${out.slice(p.end)}`;
  }
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

function cleanForeignPhoneLines(text, namesCsv = '', ownerContact = '') {
  const ownerPhones = new Set(extractNormalizedPhones(ownerContact).map((p) => p.digits));
  const namePattern = buildNamePattern(namesCsv);
  const rawLines = String(text || '').split(/\r?\n/);
  const cleanedLines = [];

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    const trimmed = rawLine.trim();
    const foreignPhones = extractNormalizedPhones(trimmed).filter((p) => !ownerPhones.has(p.digits));
    if (foreignPhones.length === 0) {
      cleanedLines.push(rawLine);
      continue;
    }

    const startsWithContact =
      /^[^\p{L}\p{N}]*(?:lh|liên hệ|lien he|zalo|call|sđt|sdt|đt|dt|điện thoại|dien thoai|hotline|gọi|goi|alo|ib|inbox|tel|phone|em\s+|anh\s+|chị\s+|chi\s+|mr\.?\s*|ms\.?\s*|(?:\+?84\s*\(0\)|\+?84|0)[.\-\s\u00a0_]?\d)/iu.test(
        trimmed
      ) ||
      (namePattern &&
        new RegExp(`^[^\\p{L}\\p{N}]*(?:${namePattern})\\b`, 'iu').test(trimmed));

    if (startsWithContact) {
      const nextTrimmed = (rawLines[i + 1] || '').trim();
      const hasRealEstateSpec = /(?:\bm2\b|\btỷ\b|\bty\b|\btriệu\b|\bdt\b|\bngang\b|\bthổ cư\b)/i.test(
        nextTrimmed
      );
      if (
        nextTrimmed &&
        nextTrimmed.length <= 50 &&
        !hasRealEstateSpec &&
        (/^(?:việc|viec|làm việc|lam viec|lv\b|gặp|gap\b|xem đất|xem dat|xem nhà|xem nha|chủ|chu\b|giá tốt|gia tot|thương lượng|thuong luong|trực tiếp|truc tiep|để|de\b|tư vấn|tu van|chính chủ|chinh chu)/i.test(
          nextTrimmed
        ) ||
          (namePattern && new RegExp(`^(?:${namePattern})\\b`, 'iu').test(nextTrimmed)))
      ) {
        i++;
      }
      continue;
    }

    const firstForeign = extractNormalizedPhones(rawLine).find((p) => !ownerPhones.has(p.digits));
    if (firstForeign) {
      const windowStart = Math.max(0, firstForeign.index - 45);
      const prefixWindow = rawLine.slice(windowStart, firstForeign.index);
      const cueMatch = prefixWindow.match(
        /(?:\s*[\-–—|,:(]\s*)?(?:\b(?:lh|liên hệ|lien he|zalo|call|sđt|sdt|số điện thoại|so dien thoai|điện thoại|dien thoai|hotline|gọi|goi|alo|ib|inbox|tel|phone)\b|(?:\b(?:đt|dt)\b(?=\s*[:.]?\s*(?:\+?84|0))))/iu
      );
      const sepMatch = prefixWindow.match(/\s*[\-–—|,:(]+\s*$/);
      const cutIndex = cueMatch
        ? windowStart + cueMatch.index
        : sepMatch
        ? windowStart + sepMatch.index
        : firstForeign.index;
      if (cutIndex > 0) {
        const kept = scrubRemainingForeignPhones(
          rawLine.slice(0, cutIndex).replace(/[\s\-–—|,:(]+$/g, '').trimEnd(),
          ownerPhones
        );
        if (kept) cleanedLines.push(kept);
      }
    }
  }

  return scrubRemainingForeignPhones(cleanedLines.join('\n'), ownerPhones);
}

function sanitizeForeignPhones(text, settings = {}) {
  const input = String(text || '');
  const foreign = findForeignPhones(input, settings);
  if (foreign.length === 0) {
    return { text: input, removedPhones: [] };
  }
  const cleaned = cleanForeignPhoneLines(
    input,
    settings.strip_phone_and_names || '',
    settings.contact_replacement || ''
  ).replace(/\n{4,}/g, '\n\n\n');
  return {
    text: cleaned,
    removedPhones: foreign.map((p) => p.raw),
  };
}

function stripTrailingContactAndTags(text, namesCsv = '', ownerContact = '') {
  let out = String(text || '');

  // Strip trailing Facebook UI noise
  out = out.replace(
    /(\s*(?:…|\.\.\.)?\s*(?:Xem thêm|See more|Ẩn bớt|See less))+$/gi,
    ''
  );

  // Strip trailing hashtags at the end of the post
  out = out.replace(/(\s*#[\p{L}\p{N}_]+)+\s*$/gu, '').trim();

  const ownerPhones = new Set(extractNormalizedPhones(ownerContact).map((p) => p.digits));
  const namePattern = buildNamePattern(namesCsv);

  const phoneRegex =
    /(?:0|\+?84)[\s.\-]?\d{2,3}[\s.\-]?\d{3}[\s.\-]?\d{3,4}/i;
  const contactCueRegex =
    /(?:^|[\s\-–—|,.:;])(?:lh|liên hệ|lien he|zalo|call|sđt|sdt|đt|dt|hotline|gặp|gap)\b/i;

  // Pass 1: Full-text scan for ANY foreign phone numbers anywhere in the post
  const pass1 = cleanForeignPhoneLines(out, namesCsv, ownerContact);

  // Pass 2: Trailing contact/name/hashtag cleanup
  const lines = pass1 ? pass1.split(/\r?\n/) : [];
  let inspected = 0;
  while (lines.length > 0 && inspected < 4) {
    const rawLine = lines[lines.length - 1];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      lines.pop();
      continue;
    }
    inspected++;

    const lower = trimmed.toLowerCase();
    const foreignPhones = extractNormalizedPhones(trimmed).filter((p) => !ownerPhones.has(p.digits));
    const hasPhone = foreignPhones.length > 0 || (ownerPhones.size === 0 && phoneRegex.test(trimmed));
    const hasName = namePattern
      ? new RegExp(`(?:^|\\s)(?:${namePattern})(?:\\s|$|[.,!?;:])`, 'i').test(
          lower
        )
      : false;
    const hasCue = contactCueRegex.test(lower);

    if (hasPhone || (hasName && (hasCue || trimmed.length <= 40 || /\b(?:nắm chủ|lv chủ|làm việc chủ|chủ gửi|chính chủ|đất biển)\b/i.test(lower)))) {
      // Check if contact starts the line (ignoring leading emojis/symbols)
      const startsWithContact =
        /^[^\p{L}\p{N}]*(?:lh|liên hệ|lien he|zalo|call|sđt|sdt|đt|dt|hotline|em\s+|(?:0|\+?84)[.\-\s\u00a0_]?\d)/iu.test(
          trimmed
        ) ||
        (namePattern &&
          new RegExp(
            `^[^\\p{L}\\p{N}]*(?:${namePattern})\\b`,
            'iu'
          ).test(trimmed));

      if (startsWithContact) {
        lines.pop();
        continue;
      }

      // Mid-line contact at the end: strip from separator/cue/phone to end
      const midCut = rawLine.search(
        /(?:\s*[\-–—|,]\s*)?(?:lh|liên hệ|lien he|zalo|call|sđt|sdt|hotline|(?:0|\+?84)[\s.\-]?\d{2,3}[\s.\-]?\d{3}[\s.\-]?\d{3,4})/i
      );
      if (midCut > 0) {
        lines[lines.length - 1] = rawLine.slice(0, midCut).trimEnd();
      } else {
        lines.pop();
      }
      continue;
    }

    break;
  }

  out = lines.join('\n').trim();
  // Strip any stray trailing hashtags exposed after removing contact line
  out = out.replace(/(\s*#[\p{L}\p{N}_]+)+\s*$/gu, '').trim();
  return out;
}

function detectLocationHashtags(text, settings = {}) {
  const norm = removeDiacritics(text).toLowerCase();

  // Priority 1: Phước Hải (must be checked before Đất Đỏ because some posts say "Phước Hải - Đất Đỏ")
  if (/\bphuoc\s*hai\b|phuochai/.test(norm)) {
    return (settings.hashtags_phuoc_hai || '').trim();
  }

  // Priority 2: Đất Đỏ
  if (/\bdat\s*do\b|datdo/.test(norm)) {
    return (settings.hashtags_dat_do || '').trim();
  }

  // Priority 3: Other locations
  const areaDict = [
    [/\blong\s*hai\b/, '#longhai'],
    [/\blong\s*dien\b/, '#longdien'],
    [/\bba\s*ria\b/, '#baria'],
    [/\bvung\s*tau\b/, '#vungtau'],
    [/\bho\s*tram\b/, '#hotram'],
    [/\bxuyen\s*moc\b/, '#xuyenmoc'],
    [/\bchau\s*duc\b/, '#chauduc'],
    [/\bphu\s*my\b/, '#phumy'],
    [/\bloc\s*an\b/, '#locan'],
    [/\bbinh\s*chau\b/, '#binhchau'],
    [/\blong\s*tan\b/, '#longtan'],
    [/\blang\s*dai\b/, '#langdai'],
  ];

  const matched = [];
  for (const [re, tag] of areaDict) {
    if (re.test(norm)) matched.push(tag);
  }
  const baseOther = (settings.hashtags_other || '').trim().split(/\s+/).filter(Boolean);
  return Array.from(new Set([...matched, ...baseOther])).join(' ');
}

function applyRuleEdits(text, settings = {}, destination = null) {
  const rawTextForLocation = String(text || '');
  let out = rawTextForLocation;

  const rules = db.safeJsonParse(settings.rule_replacements_json || '[]', []);
  if (Array.isArray(rules)) {
    for (const rule of rules) {
      if (!rule || !rule.find) continue;
      const replaceVal = rule.replace !== undefined ? String(rule.replace) : '';
      out = out.split(String(rule.find)).join(replaceVal);
    }
  }

  if (
    (settings.contact_replacement || '').trim() ||
    (settings.strip_phone_and_names || '').trim()
  ) {
    out = stripTrailingContactAndTags(
      out,
      settings.strip_phone_and_names || '',
      settings.contact_replacement || ''
    );
  }

  out = normalizeWhitespace(out);

  const prefix = expandSpintax(settings.default_prefix || '').trim();
  if (prefix && !out.startsWith(prefix)) {
    out = out ? `${prefix}\n\n${out}` : prefix;
  }

  const contactReplacement = expandSpintax(
    settings.contact_replacement || ''
  ).trim();
  if (contactReplacement && !out.includes(contactReplacement)) {
    out = out ? `${out}\n${contactReplacement}` : contactReplacement;
  }

  const globalFooter = expandSpintax(settings.default_footer || '').trim();
  if (globalFooter && !out.includes(globalFooter)) {
    out = out ? `${out}\n\n${globalFooter}` : globalFooter;
  }

  const destFooter = expandSpintax(destination?.footer_text || '').trim();
  if (destFooter && !out.includes(destFooter)) {
    out = out ? `${out}\n\n${destFooter}` : destFooter;
  }

  const areaHashtags = detectLocationHashtags(rawTextForLocation, settings);
  const extraHashtags = expandSpintax(settings.default_hashtags || '').trim();
  const combinedTags = Array.from(
    new Set(
      `${areaHashtags} ${extraHashtags}`
        .trim()
        .split(/\s+/)
        .filter(Boolean)
    )
  ).join(' ');

  if (combinedTags) {
    const blankLines = Math.min(
      5,
      Math.max(2, Number(settings.hashtag_blank_lines) || 3)
    );
    const gap = '\n'.repeat(blankLines);
    out = out ? `${out}${gap}${combinedTags}` : combinedTags;
  }

  return out.trim();
}

function stripMarkdownForFacebook(text) {
  return String(text || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*\*\s+/gm, '• ')
    .trim();
}

async function rewriteWithAI(text, settings = {}) {
  const apiKey = (settings.ai_api_key || '').trim();
  if (!apiKey) {
    throw new Error('Chưa cấu hình AI API Key trong phần Cài đặt.');
  }

  const provider = settings.ai_provider || 'gemini';
  const promptBase = `${
    settings.ai_prompt ||
    'Hãy viết lại nhẹ nhàng bài viết Facebook sau bằng tiếng Việt tự nhiên, giữ nguyên ý chính và thông tin liên hệ.'
  } Không dùng ký tự định dạng Markdown như **in đậm** hay dấu * đầu dòng.`;
  const fullPrompt = `${promptBase}\n\n---\n${text}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);

  try {
    if (provider === 'gemini') {
      const configuredModel = (settings.ai_model || 'gemini-3.5-flash-lite').trim();
      const candidates = Array.from(
        new Set([
          configuredModel,
          'gemini-3.5-flash-lite',
          'gemini-3.5-flash',
          'gemini-flash-latest',
        ])
      );
      let lastErr = null;
      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i];
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          model
        )}:generateContent?key=${encodeURIComponent(apiKey)}`;

        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: fullPrompt }] }],
          }),
        });

        if (!res.ok) {
          const errText = await res.text();
          lastErr = new Error(`Gemini API lỗi ${res.status}: ${errText.slice(0, 200)}`);
          if (res.status === 404 && i < candidates.length - 1) {
            continue;
          }
          throw lastErr;
        }

        const data = await res.json();
        const candidateText =
          data?.candidates?.[0]?.content?.parts
            ?.map((p) => p.text || '')
            .join('')
            .trim() || '';

        if (!candidateText) {
          throw new Error('Gemini API không trả về nội dung.');
        }
        return stripMarkdownForFacebook(candidateText);
      }
      throw lastErr || new Error('Gemini API không khả dụng.');
    }

    // OpenAI-compatible
    const baseUrl = (
      settings.ai_base_url || 'https://api.openai.com/v1'
    ).replace(/\/+$/, '');
    const model = (settings.ai_model || 'gpt-4o-mini').trim();
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: promptBase },
          { role: 'user', content: text },
        ],
        temperature: 0.7,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`AI API lỗi ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content?.trim() || '';
    if (!content) {
      throw new Error('AI API không trả về nội dung.');
    }
    return stripMarkdownForFacebook(content);
  } finally {
    clearTimeout(timer);
  }
}

async function processPostText(
  originalText,
  { mode = 'rule', settings = null, destination = null, strictAi = false } = {}
) {
  const cfg = settings || db.getAllSettings();
  const baseText = String(originalText || '');

  if (mode === 'none') {
    const destFooter = expandSpintax(destination?.footer_text || '').trim();
    if (destFooter && !baseText.includes(destFooter)) {
      return normalizeWhitespace(
        baseText ? `${baseText}\n\n${destFooter}` : destFooter
      );
    }
    return normalizeWhitespace(baseText);
  }

  let workingText = baseText;
  if (mode === 'ai' && baseText.trim().length > 0) {
    const preCleanedForAi = stripTrailingContactAndTags(
      baseText,
      cfg.strip_phone_and_names || '',
      cfg.contact_replacement || ''
    );
    try {
      workingText = await rewriteWithAI(preCleanedForAi || baseText, cfg);
    } catch (err) {
      db.addLog(
        'warn',
        'rewriter',
        `AI viết lại thất bại (${err.message}), tự động chuyển sang sửa theo quy tắc.`
      );
      if (strictAi) {
        throw err;
      }
      workingText = baseText;
    }
  }

  return applyRuleEdits(workingText, cfg, destination);
}

function isRealEstatePost(text) {
  const norm = removeDiacritics(text).toLowerCase();
  if (!norm.trim()) return false;

  const groups = [
    /\b(dt|dien tich|ngang\s*\d|\d+\s*x\s*\d+)\b|\d+[.,]?\d*\s*(m2|ha|hecta|sao|mau)\b/i,
    /\b(tho cu|full tc|\d+\s*tc|quy hoach|so hong|so do|so san|phan lo|tach thua|dat o)\b/i,
    /\b(mat tien|duong nhua|truc chinh|tinh lo|quoc lo|lo goc|2 mat tien|cach bien|view nui|view bien|no hau|tai dinh cu)\b/i,
    /\b(ban dat|dat nen|nha vuon|dat bien|dat sao|dat mau|homestay|dat vuon|ban nha|can ban|ban gap|chu ngop|ha gia|xa gap|cho thue|vuon xoai|vuon mit)\b/i,
    /\b(gia\s*(chi\s*)?\d|\d+[.,x]?\d*\s*ty|\d+\s*tr\/m2|\d+\s*trieu\/m2|thuong luong|tl)\b/i,
  ];

  let score = 0;
  for (const re of groups) {
    if (re.test(norm)) score++;
  }
  return score >= 2;
}

module.exports = {
  expandSpintax,
  removeDiacritics,
  isRealEstatePost,
  extractNormalizedPhones,
  findForeignPhones,
  sanitizeForeignPhones,
  stripTrailingContactAndTags,
  detectLocationHashtags,
  stripMarkdownForFacebook,
  applyRuleEdits,
  rewriteWithAI,
  processPostText,
};
