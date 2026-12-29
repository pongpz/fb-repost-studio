const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const db = require('./db');
const rewriter = require('./rewriter');

function resolveFfmpegPath() {
  try {
    const bin = require('ffmpeg-static');
    if (bin && typeof bin === 'string' && fs.existsSync(bin)) {
      return bin;
    }
  } catch {
    // fallback to system PATH
  }
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return 'ffmpeg';
  } catch {
    return null;
  }
}

function computeFileMd5(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('md5').update(buf).digest('hex');
}

function probeVideoInfo(filePath, ffmpegBin) {
  return new Promise((resolve) => {
    execFile(ffmpegBin, ['-i', filePath], { timeout: 20000 }, (err, stdout, stderr) => {
      const out = String(stderr || err?.stderr || stdout || '');
      let durationSec = 0;
      const m = out.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      if (m) {
        durationSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
      }
      const hasAudio = /Stream #\d+:\d+.*Audio:/i.test(out);
      resolve({ durationSec, hasAudio });
    });
  });
}

function runExecFile(bin, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(String(stderr || err.message || 'FFmpeg error').slice(-400)));
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

async function createUniqueVideoVariant(
  srcPath,
  { variantTag = '', outputDir = path.join(db.MEDIA_DIR, 'video_variants') } = {}
) {
  if (!srcPath || !fs.existsSync(srcPath)) {
    throw new Error(`Không tìm thấy file video gốc: ${srcPath || '(trống)'}`);
  }
  const ffmpegBin = resolveFfmpegPath();
  if (!ffmpegBin) {
    throw new Error('Chưa có FFmpeg trên máy. Hãy chạy npm install hoặc kiểm tra cập nhật.');
  }
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const { durationSec, hasAudio } = await probeVideoInfo(srcPath, ffmpegBin);
  const speed = Number((1.01 + Math.random() * 0.025).toFixed(3));
  const trimStart = durationSec > 4 ? Number((0.25 + Math.random() * 0.3).toFixed(2)) : 0;
  const trimEnd = durationSec > 5 ? Number((0.2 + Math.random() * 0.3).toFixed(2)) : 0;
  const brightness = Number((Math.random() * 0.024 - 0.012).toFixed(4));
  const contrast = Number((0.99 + Math.random() * 0.03).toFixed(3));
  const saturation = Number((0.98 + Math.random() * 0.05).toFixed(3));

  const safeTag = String(variantTag || 'var').replace(/[^a-zA-Z0-9_-]/g, '');
  const outputPath = path.join(
    outputDir,
    `${safeTag}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`
  );

  const args = ['-y'];
  if (trimStart > 0) {
    args.push('-ss', String(trimStart));
  }
  args.push('-i', srcPath);
  if (trimEnd > 0 && durationSec - trimStart - trimEnd > 1.5) {
    args.push('-t', String((durationSec - trimStart - trimEnd).toFixed(2)));
  }

  const vf = `setpts=PTS/${speed},eq=brightness=${brightness}:contrast=${contrast}:saturation=${saturation},scale=trunc(iw/2)*2:trunc(ih/2)*2`;
  args.push('-vf', vf);

  if (hasAudio) {
    args.push('-af', `atempo=${speed}`, '-c:a', 'aac', '-b:a', '128k');
  } else {
    args.push('-an');
  }

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-pix_fmt',
    'yuv420p',
    '-map_metadata',
    '-1',
    '-metadata',
    `comment=var_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    '-movflags',
    '+faststart',
    outputPath
  );

  await runExecFile(ffmpegBin, args, 180000);

  const originalMd5 = computeFileMd5(srcPath);
  const variantMd5 = computeFileMd5(outputPath);
  const sizeBytes = fs.statSync(outputPath).size || 0;

  return {
    outputPath,
    originalMd5,
    variantMd5,
    sizeBytes,
    params: { speed, trimStart, trimEnd, brightness, contrast, saturation, hasAudio },
  };
}

async function rewriteVideoCaption(originalCaption, { mode = 'auto', settings = null } = {}) {
  const cfg = settings || db.getAllSettings();
  const base = rewriter.sanitizeForeignPhones(originalCaption || '', cfg).text.trim();
  if (mode === 'keep' || !base) {
    return base;
  }

  const hasAiKey = Boolean((cfg.ai_api_key || '').trim());
  const useAi = mode === 'ai' || (mode === 'auto' && hasAiKey);

  if (useAi) {
    try {
      const aiText = await rewriter.rewriteWithAI(base, {
        ...cfg,
        ai_prompt:
          'Hãy viết lại nhẹ nhàng caption video ngắn BĐS sau bằng tiếng Việt tự nhiên, giữ nguyên số liệu diện tích/giá/vị trí, thông tin liên hệ và hashtag chính, đổi cách mở đầu và diễn đạt để khác bản gốc. Không dùng Markdown.',
      });
      if (aiText && aiText.trim()) {
        return rewriter.sanitizeForeignPhones(aiText, cfg).text.trim();
      }
    } catch {
      // fallback to spintax variation
    }
  }

  const lines = base.split(/\r?\n/);
  const tagLines = [];
  const bodyLines = [];
  for (const l of lines) {
    const t = l.trim();
    if (t && /^#[\p{L}\p{N}_]+(?:\s+#[\p{L}\p{N}_]+)*$/u.test(t)) {
      tagLines.push(t);
    } else {
      bodyLines.push(l);
    }
  }

  const hook = rewriter.expandSpintax(
    '{🔥 Siêu phẩm đáng xem|🏡 Hàng đẹp giá tốt|✨ Lô đất tiềm năng|💥 Cơ hội đẹp hôm nay|📍 Cập nhật mới nhất}'
  );
  const bodyStr = bodyLines.join('\n').trim();
  const bodyWithHook = bodyStr ? `${hook}\n${bodyStr}` : hook;

  let tagsOut = '';
  if (tagLines.length > 0) {
    const allTags = tagLines.join(' ').split(/\s+/).filter(Boolean);
    if (allTags.length > 2) {
      const first = allTags[0];
      const rest = allTags.slice(1).sort(() => Math.random() - 0.5);
      tagsOut = [first, ...rest].join(' ');
    } else {
      tagsOut = allTags.join(' ');
    }
  }

  const combined = tagsOut ? `${bodyWithHook}\n\n${tagsOut}` : bodyWithHook;
  return rewriter.sanitizeForeignPhones(combined, cfg).text.trim();
}

module.exports = {
  resolveFfmpegPath,
  computeFileMd5,
  probeVideoInfo,
  createUniqueVideoVariant,
  rewriteVideoCaption,
};
