/**
 * OUREL ADS — Media Compression
 * Images: sharp -> resized WebP (metadata stripped).
 * Videos: ffmpeg -> H.264 MP4 (scaled, CRF, +faststart for progressive streaming)
 *         + a poster frame extracted from the video (WebP via sharp).
 * If ffmpeg is unavailable (e.g. minimal production image), uploads still work:
 * the original file is kept and `compressed: false` is returned.
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { logger } = require('./logger');

let ffmpegAvailableCache = null;

function isFFmpegAvailable() {
  if (ffmpegAvailableCache !== null) return ffmpegAvailableCache;
  try {
    const result = spawnSync('ffmpeg', ['-version'], { timeout: 5000, encoding: 'utf8' });
    ffmpegAvailableCache = result.status === 0;
  } catch (_) {
    ffmpegAvailableCache = false;
  }
  return ffmpegAvailableCache;
}

function getFileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch (_) {
    return 0;
  }
}

function runFFmpeg(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('ffmpeg timed out'));
    }, timeoutMs);
    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });
    child.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim().slice(-500)}`));
    });
  });
}

async function compressImageFile(filePath, options = {}) {
  const { maxWidth = 1920, quality = 78 } = options;
  const originalSize = getFileSize(filePath);
  const result = {
    filePath,
    filename: path.basename(filePath),
    ext: path.extname(filePath).slice(1).toLowerCase(),
    size: originalSize,
    originalSize,
    compressed: false,
  };

  let sharp;
  try {
    sharp = require('sharp');
  } catch (_) {
    logger.warn('sharp unavailable — image kept as uploaded', { filePath });
    return result;
  }

  try {
    const metadata = await sharp(filePath).metadata();
    // SVG/GIF keep original format (vector / animated); everything else -> WebP.
    if (metadata.format === 'svg' || (metadata.format === 'gif' && (metadata.pages || 1) > 1)) {
      return result;
    }

    const dir = path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath));
    const outPath = path.join(dir, `${base}.webp`);
    await sharp(filePath)
      .rotate()
      .resize({ width: maxWidth, withoutEnlargement: true })
      .webp({ quality, effort: 4 })
      .toFile(outPath);

    const outSize = getFileSize(outPath);
    if (!outSize) throw new Error('compressed image is empty');

    if (outSize >= originalSize && path.resolve(outPath) !== path.resolve(filePath)) {
      // Original was already smaller (e.g. an efficiently encoded WebP) — keep it.
      fs.unlinkSync(outPath);
      return result;
    }

    if (path.resolve(outPath) !== path.resolve(filePath)) {
      fs.unlinkSync(filePath);
    }
    return {
      filePath: outPath,
      filename: path.basename(outPath),
      ext: 'webp',
      size: outSize,
      originalSize,
      compressed: true,
      width: metadata.width || null,
      height: metadata.height || null,
    };
  } catch (err) {
    logger.warn('Image compression failed, keeping original upload', { filePath, error: err.message });
    return result;
  }
}

async function extractVideoPoster(videoPath, posterBasePath, options = {}) {
  const { maxWidth = 720, quality = 72 } = options;
  const tmpJpg = `${posterBasePath}.tmp.jpg`;
  const posterPath = `${posterBasePath}.webp`;
  try {
    let extracted = false;
    for (const seek of ['1', '0']) {
      try {
        await runFFmpeg(['-y', '-ss', seek, '-i', videoPath, '-frames:v', '1', '-q:v', '3', tmpJpg], 60000);
        if (getFileSize(tmpJpg) > 0) { extracted = true; break; }
      } catch (_) { /* try earlier seek */ }
    }
    if (!extracted) return null;

    const sharp = require('sharp');
    await sharp(tmpJpg)
      .resize({ width: maxWidth, withoutEnlargement: true })
      .webp({ quality, effort: 4 })
      .toFile(posterPath);
    try { fs.unlinkSync(tmpJpg); } catch (_) { }
    return getFileSize(posterPath) ? posterPath : null;
  } catch (err) {
    logger.warn('Video poster extraction failed', { videoPath, error: err.message });
    try { fs.unlinkSync(tmpJpg); } catch (_) { }
    return null;
  }
}

async function compressVideoFile(filePath, options = {}) {
  const {
    maxWidth = 720,
    crf = 28,
    posterMaxWidth = 720,
    generatePoster = true,
  } = options;
  const originalSize = getFileSize(filePath);
  const result = {
    filePath,
    filename: path.basename(filePath),
    ext: path.extname(filePath).slice(1).toLowerCase(),
    size: originalSize,
    originalSize,
    compressed: false,
    ffmpegAvailable: isFFmpegAvailable(),
    posterPath: null,
  };
  if (!result.ffmpegAvailable) {
    logger.warn('ffmpeg unavailable — video kept as uploaded (no compression/poster)', { filePath });
    return result;
  }

  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  const outPath = path.join(dir, `${base}-compressed.mp4`);
  const timeoutMs = parseInt(process.env.MEDIA_FFMPEG_TIMEOUT_MS, 10) || 5 * 60 * 1000;

  try {
    await runFFmpeg([
      '-y',
      '-i', filePath,
      '-vf', `scale='min(${maxWidth},iw)':-2`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', String(crf),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '96k',
      '-movflags', '+faststart',
      outPath,
    ], timeoutMs);
  } catch (err) {
    logger.warn('Video compression failed, keeping original upload', { filePath, error: err.message });
    try { fs.unlinkSync(outPath); } catch (_) { }
    return result;
  }

  const outSize = getFileSize(outPath);
  let finalPath = filePath;
  if (outSize > 0 && outSize < originalSize) {
    finalPath = outPath;
    result.compressed = true;
    result.size = outSize;
    result.ext = 'mp4';
    result.filename = path.basename(outPath);
    try { fs.unlinkSync(filePath); } catch (_) { }
  } else {
    // Compressed output not smaller — keep original file, still useful for poster/faststart-less playback.
    try { fs.unlinkSync(outPath); } catch (_) { }
    logger.info('Compressed video was not smaller than original — keeping original', { filePath, originalSize, compressedSize: outSize });
  }
  result.filePath = finalPath;

  if (generatePoster) {
    const posterBase = path.join(dir, `${path.basename(finalPath, path.extname(finalPath))}-poster`);
    result.posterPath = await extractVideoPoster(finalPath, posterBase, { maxWidth: posterMaxWidth });
  }
  return result;
}

module.exports = {
  compressImageFile,
  compressVideoFile,
  extractVideoPoster,
  isFFmpegAvailable,
  getFileSize,
};
