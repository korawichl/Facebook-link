export const ALLOWED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm', '.mkv'] as const;

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/matroska',
  'application/octet-stream', // Some mobile browsers omit MIME for .mkv/.mov
]);

export interface VideoFileValidation {
  valid: boolean;
  normalizedMimeType: string;
  extension: string;
  warning?: string;
  error?: string;
}

export interface VideoProbeResult {
  duration: number;
  width: number;
  height: number;
  thumbnailBlob: Blob | null;
  playableInBrowser: boolean;
}

export function validateVideoFile(file: File): VideoFileValidation {
  if (!file || file.size <= 0) {
    return {
      valid: false,
      normalizedMimeType: '',
      extension: '',
      error: 'File is empty or unreadable.',
    };
  }

  const lowerName = file.name.toLowerCase();
  const extMatch = ALLOWED_VIDEO_EXTENSIONS.find((ext) => lowerName.endsWith(ext));

  if (!extMatch && !file.type.startsWith('video/')) {
    return {
      valid: false,
      normalizedMimeType: file.type,
      extension: '',
      error: 'Unsupported file format. Please select MP4, MOV, WEBM, or MKV video files.',
    };
  }

  let normalizedMime = file.type;
  if (!normalizedMime || normalizedMime === 'application/octet-stream') {
    if (extMatch === '.mp4') normalizedMime = 'video/mp4';
    else if (extMatch === '.mov') normalizedMime = 'video/quicktime';
    else if (extMatch === '.webm') normalizedMime = 'video/webm';
    else if (extMatch === '.mkv') normalizedMime = 'video/x-matroska';
    else normalizedMime = 'video/mp4';
  }

  const warning =
    extMatch === '.mkv'
      ? 'MKV playback depends on your mobile browser codec support. Compress to MP4 (H.264/AAC) for universal offline playback.'
      : undefined;

  return {
    valid: true,
    normalizedMimeType: normalizedMime,
    extension: extMatch ?? '.mp4',
    warning,
  };
}

/**
 * Generates a fast, memory-safe fingerprint using file size + first 64KB + last 64KB
 * hashed with SHA-256 (or deterministic fallback if subtle crypto unavailable in insecure context).
 * Avoids reading entire 500MB files into RAM just for duplicate detection.
 */
export async function computeFastFileFingerprint(file: Blob): Promise<string> {
  const CHUNK = 64 * 1024;
  const size = file.size;
  const headBuf = await file.slice(0, Math.min(CHUNK, size)).arrayBuffer();
  const tailStart = Math.max(0, size - CHUNK);
  const tailBuf =
    tailStart > 0 ? await file.slice(tailStart, size).arrayBuffer() : new ArrayBuffer(0);

  const metaBytes = new TextEncoder().encode(`v2:${size}:${file.type || 'bin'}:`);
  const combined = new Uint8Array(metaBytes.length + headBuf.byteLength + tailBuf.byteLength);
  combined.set(metaBytes, 0);
  combined.set(new Uint8Array(headBuf), metaBytes.length);
  combined.set(new Uint8Array(tailBuf), metaBytes.length + headBuf.byteLength);

  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const hashBuffer = await crypto.subtle.digest('SHA-256', combined);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // Deterministic non-crypto fallback (e.g., plain HTTP LAN testing on mobile)
  let h1 = 0x811c9dc5;
  for (let i = 0; i < combined.length; i++) {
    h1 ^= combined[i];
    h1 = Math.imul(h1, 0x01000193);
  }
  return `fnv_${size}_${(h1 >>> 0).toString(16)}`;
}

/**
 * Probes duration, video resolution, and extracts a lightweight JPEG thumbnail
 * locally using an offscreen HTML5 <video> element.
 */
export async function probeVideoMetadata(blob: Blob): Promise<VideoProbeResult> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return {
      duration: 0,
      width: 0,
      height: 0,
      thumbnailBlob: null,
      playableInBrowser: false,
    };
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let settled = false;
    const cleanup = () => {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };

    const finish = (result: VideoProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      cleanup();
      resolve(result);
    };

    const timeoutId = setTimeout(() => {
      finish({
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        thumbnailBlob: null,
        playableInBrowser: video.videoWidth > 0,
      });
    }, 8000);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;

      if (width === 0 || height === 0) {
        finish({
          duration,
          width,
          height,
          thumbnailBlob: null,
          playableInBrowser: false,
        });
        return;
      }

      // Seek slightly past 0 to avoid black intro frames
      const targetTime = duration > 2 ? Math.min(1.5, duration * 0.15) : 0;
      try {
        video.currentTime = targetTime;
      } catch {
        finish({ duration, width, height, thumbnailBlob: null, playableInBrowser: true });
      }
    };

    video.onseeked = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;

      try {
        const maxThumbWidth = 480;
        const scale = width > maxThumbWidth ? maxThumbWidth / width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish({ duration, width, height, thumbnailBlob: null, playableInBrowser: true });
          return;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (thumbBlob) => {
            finish({
              duration,
              width,
              height,
              thumbnailBlob: thumbBlob,
              playableInBrowser: true,
            });
          },
          'image/jpeg',
          0.76
        );
      } catch {
        finish({ duration, width, height, thumbnailBlob: null, playableInBrowser: true });
      }
    };

    video.onerror = () => {
      finish({
        duration: 0,
        width: 0,
        height: 0,
        thumbnailBlob: null,
        playableInBrowser: false,
      });
    };

    video.src = url;
  });
}
