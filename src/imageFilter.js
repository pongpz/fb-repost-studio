const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const OCR_SCRIPT_PATH = path.join(__dirname, 'ocr_batch.ps1');
const OCR_MAC_BIN_PATH = path.join(__dirname, 'ocr_batch_mac');
const OCR_MAC_SCRIPT_PATH = path.join(__dirname, 'ocr_batch_mac.swift');

const DEFAULT_WATERMARK_KEYWORDS = [
  'batdongsan',
  'nhadat',
  'realty',
  'hotline',
  'zalo',
  'tiktok',
  '.com',
  '.vn',
];

function normalizeText(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function isLandCertificateText(normText) {
  return /cong hoa xa hoi|giay chung nhan|quyen su dung dat|thua dat|to ban do|chi nhanh van phong dang/.test(
    normText
  );
}

function extractOwnPhones(settings = {}) {
  const raw = String(settings.contact_replacement || '');
  const matches = raw.match(/(?:0|\+?84)[\d\s.\-]{8,13}/g) || [];
  const set = new Set();
  for (const m of matches) {
    let digits = m.replace(/\D/g, '');
    if (digits.startsWith('84') && digits.length >= 11) {
      digits = '0' + digits.slice(2);
    }
    if (digits.length === 10) set.add(digits);
  }
  return set;
}

function parseKeywords(settings = {}) {
  const raw = settings.image_watermark_keywords;
  if (!raw || !String(raw).trim()) return DEFAULT_WATERMARK_KEYWORDS;
  return String(raw)
    .split(/[,\r\n]+/)
    .map((s) => normalizeText(s))
    .filter((s) => s.length >= 3);
}

function detectWatermarkFromText(rawText, settings = {}) {
  const norm = normalizeText(rawText);
  if (!norm) {
    return { flagged: false, reasons: [], ocrText: '', isCertificate: false };
  }

  const isCert = isLandCertificateText(norm);
  const reasons = [];
  const keywords = parseKeywords(settings);

  for (const kw of keywords) {
    if (norm.includes(kw)) {
      reasons.push(`Từ khóa: ${kw}`);
    }
  }

  if (/\b[a-z]{4,}land\b/i.test(norm) || /khanhng/i.test(norm)) {
    if (!reasons.some((r) => r.includes('khanhng'))) {
      reasons.push('Logo/thương hiệu *land');
    }
  }

  if (!isCert) {
    const ownPhones = extractOwnPhones(settings);
    const compact = norm.replace(/[\s.\-]+/g, '');
    const strictMatches = compact.match(/0[35789]\d{8}/g) || [];
    for (const ph of strictMatches) {
      if (!ownPhones.has(ph)) {
        reasons.push(`SĐT trên ảnh: ${ph}`);
      }
    }
    // Tolerate 1 OCR glitch char inside a 10-char mobile token (e.g. 09å5738070)
    if (strictMatches.length === 0) {
      const tokens = norm.split(/\s+/);
      for (const tok of tokens) {
        const cleanTok = tok.replace(/[^a-z0-9]/g, '');
        if (/^0[35789][a-z0-9]{8}$/.test(cleanTok)) {
          const digitCount = (cleanTok.match(/\d/g) || []).length;
          if (digitCount >= 9 && !ownPhones.has(cleanTok)) {
            reasons.push(`SĐT trên ảnh: ${cleanTok}`);
          }
        }
      }
    }
  }

  return {
    flagged: reasons.length > 0,
    reasons: Array.from(new Set(reasons)),
    ocrText: String(rawText || '').trim(),
    isCertificate: isCert,
  };
}

function runBatchOcr(imagePaths = []) {
  const validPaths = (Array.isArray(imagePaths) ? imagePaths : []).filter(
    (p) => p && fs.existsSync(p)
  );
  if (validPaths.length === 0) return Promise.resolve(new Map());
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return Promise.resolve(new Map());
  }

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const inFile = path.join(os.tmpdir(), `ocr_in_${stamp}.json`);
  const outFile = path.join(os.tmpdir(), `ocr_out_${stamp}.json`);
  fs.writeFileSync(inFile, JSON.stringify(validPaths), 'utf8');

  let cmd = 'powershell.exe';
  let args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    OCR_SCRIPT_PATH,
    '-InputJson',
    inFile,
    '-OutputJson',
    outFile,
  ];
  if (process.platform === 'darwin') {
    if (fs.existsSync(OCR_MAC_BIN_PATH)) {
      cmd = OCR_MAC_BIN_PATH;
      args = [inFile, outFile];
    } else if (fs.existsSync(OCR_MAC_SCRIPT_PATH)) {
      cmd = 'swift';
      args = [OCR_MAC_SCRIPT_PATH, inFile, outFile];
    } else {
      try { fs.unlinkSync(inFile); } catch {}
      return Promise.resolve(new Map());
    }
  }

  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: 120000, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (err) => {
        const map = new Map();
        try {
          if (!err && fs.existsSync(outFile)) {
            const raw = fs.readFileSync(outFile, 'utf8');
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              for (const item of parsed) {
                if (item && item.path) {
                  map.set(item.path, String(item.text || ''));
                }
              }
            }
          }
        } catch {
          // ignore parse error
        } finally {
          try { fs.unlinkSync(inFile); } catch {}
          try { fs.unlinkSync(outFile); } catch {}
        }
        resolve(map);
      }
    );
  });
}

async function scanImagesForWatermarks(imagePaths = [], settings = {}) {
  const validPaths = (Array.isArray(imagePaths) ? imagePaths : []).filter(
    (p) => p && fs.existsSync(p)
  );
  if (validPaths.length === 0) {
    return { hasWatermark: false, flaggedImages: [], cleanPaths: [] };
  }

  const ocrMap = await runBatchOcr(validPaths);
  const flaggedImages = [];
  const cleanPaths = [];

  for (const p of validPaths) {
    const text = ocrMap.get(p) || '';
    const check = detectWatermarkFromText(text, settings);
    if (check.flagged) {
      flaggedImages.push({ path: p, ...check });
    } else {
      cleanPaths.push(p);
    }
  }

  return {
    hasWatermark: flaggedImages.length > 0,
    flaggedImages,
    cleanPaths,
  };
}

module.exports = {
  normalizeText,
  isLandCertificateText,
  detectWatermarkFromText,
  runBatchOcr,
  scanImagesForWatermarks,
};
