import { FFmpeg } from '@ffmpeg/ffmpeg';
import { toBlobURL } from '@ffmpeg/util';
import { db } from '../db/database';
import { storageManager } from '../storage/storageManager';
import type {
  CompressionJobRecord,
  CompressionPreset,
  CompressionPresetId,
  StorageCapabilities,
  StorageQuotaInfo,
  VideoRecord,
} from '../types/models';
import { formatBytes, generateId, sanitizeFilename } from '../utils/format';

export const COMPRESSION_PRESETS: readonly CompressionPreset[] = [
  {
    id: 'ultra_small',
    code: 'A',
    name: 'ULTRA SMALL',
    label: 'Preset A · Ultra Small',
    maxHeight: 480,
    crf: 29,
    audioBitrateKbps: 64,
    description: '480p · CRF 29 · 64 kbps AAC — maximum space savings for long lectures.',
    recommendedFor: 'Low storage phones & talking-head lessons',
  },
  {
    id: 'small',
    code: 'B',
    name: 'SMALL',
    label: 'Preset B · Small',
    maxHeight: 720,
    crf: 28,
    audioBitrateKbps: 96,
    description: '720p · CRF 28 · 96 kbps AAC — crisp slides with compact file size.',
    recommendedFor: 'Slide decks & whiteboard videos on mobile',
  },
  {
    id: 'balanced',
    code: 'C',
    name: 'BALANCED',
    label: 'Preset C · Balanced',
    maxHeight: 720,
    crf: 25,
    audioBitrateKbps: 128,
    description: '720p · CRF 25 · 128 kbps AAC — sharp educational text & clear voice.',
    recommendedFor: 'Coding tutorials & formula-heavy lessons',
  },
  {
    id: 'high_quality',
    code: 'D',
    name: 'HIGH QUALITY',
    label: 'Preset D · High Quality',
    maxHeight: 1080,
    crf: 23,
    audioBitrateKbps: 128,
    description: '1080p · CRF 23 · 128 kbps AAC — fine detail preservation without upscaling.',
    recommendedFor: 'Small IDE text, schematics & dense diagrams',
  },
] as const;

export function getPresetById(id: CompressionPresetId): CompressionPreset {
  return COMPRESSION_PRESETS.find((p) => p.id === id) ?? COMPRESSION_PRESETS[2];
}

export interface SafetyAssessment {
  canProceed: boolean;
  riskLevel: 'safe' | 'caution' | 'high_risk' | 'blocked';
  estimatedTempBytes: number;
  warnings: string[];
  recommendations: string[];
  blockReason: string | null;
}

/**
 * Mobile Performance Protection pre-flight check before invoking FFmpeg.wasm.
 */
export function evaluateCompressionSafety(
  video: VideoRecord,
  preset: CompressionPreset,
  caps: StorageCapabilities,
  quota: StorageQuotaInfo
): SafetyAssessment {
  const warnings: string[] = [];
  const recommendations: string[] = [];
  let riskLevel: SafetyAssessment['riskLevel'] = 'safe';
  let blockReason: string | null = null;

  const inputSize = video.originalFileRef?.size ?? video.originalSize ?? 0;
  // FFmpeg.wasm holds input + working buffers + output in memory/storage; reserve ~2.5x input
  const estimatedTempBytes = Math.max(25 * 1024 * 1024, Math.round(inputSize * 2.5));

  // 1. Browser compatibility
  if (!caps.wasmSupported || !caps.workerSupported) {
    return {
      canProceed: false,
      riskLevel: 'blocked',
      estimatedTempBytes,
      warnings: ['WebAssembly or Web Workers are unavailable in this browser.'],
      recommendations: ['Use a modern version of Chrome, Safari, or Edge for local compression.'],
      blockReason: 'This browser does not support WebAssembly Web Workers required by FFmpeg.wasm.',
    };
  }

  if (!video.originalFileRef) {
    return {
      canProceed: false,
      riskLevel: 'blocked',
      estimatedTempBytes,
      warnings: ['No original local video file is attached to this item.'],
      recommendations: ['Import the video file first in the Import tab.'],
      blockReason: 'Original video file is missing.',
    };
  }

  // 2. Storage quota check
  if (quota.supported && quota.availableBytes > 0 && estimatedTempBytes > quota.availableBytes) {
    blockReason = `Estimated temporary space required (${formatBytes(estimatedTempBytes)}) exceeds available browser storage (${formatBytes(quota.availableBytes)}).`;
    return {
      canProceed: false,
      riskLevel: 'blocked',
      estimatedTempBytes,
      warnings: [blockReason],
      recommendations: [
        'Clean temporary/orphaned files in Settings.',
        'Export and delete older watched videos to free local space.',
      ],
      blockReason,
    };
  }

  const isMobile = caps.platformHint === 'ios' || caps.platformHint === 'android';

  // 3. Input file size check
  const mb = inputSize / (1024 * 1024);
  if (mb > 350) {
    riskLevel = 'high_risk';
    warnings.push(
      `Large input file (${formatBytes(inputSize)}). Browser WebAssembly memory limits on smartphones often fail above 300–400 MB.`
    );
    recommendations.push(
      'Prefer Preset A (480p) or Preset B (720p Small), or split/trim the video before compressing.'
    );
  } else if (mb > 150 && isMobile) {
    riskLevel = 'caution';
    warnings.push(
      `Input is ${formatBytes(inputSize)}. Compressing on a mobile browser may take several minutes and warm the device.`
    );
    recommendations.push('Keep the app open in the foreground and plug in your charger if possible.');
  }

  // 4. Video duration check
  if (video.duration > 45 * 60) {
    riskLevel = riskLevel === 'high_risk' ? 'high_risk' : 'caution';
    warnings.push(
      `Long video duration (${Math.round(video.duration / 60)} min). Software H.264 encoding in WebAssembly takes significant time.`
    );
    recommendations.push('Use Preset A (480p) or Preset B (720p Small) for faster encoding.');
  }

  // 5. Device memory indicators
  if (caps.deviceMemoryGb !== null && caps.deviceMemoryGb <= 4 && mb > 120) {
    riskLevel = 'high_risk';
    warnings.push(
      `Device reports ${caps.deviceMemoryGb} GB RAM. Large 1080p encodes may be killed by the mobile OS.`
    );
    if (preset.maxHeight >= 1080) {
      recommendations.push('Switch from 1080p High Quality to 720p Small or 480p Ultra Small.');
    }
  }

  // 6. Platform background processing transparency
  if (isMobile) {
    warnings.push(
      'Mobile browsers pause or terminate Web Workers when you switch apps or lock the screen. Keep this screen active until compression finishes.'
    );
  }

  return {
    canProceed: true,
    riskLevel,
    estimatedTempBytes,
    warnings,
    recommendations,
    blockReason: null,
  };
}

export function buildFfmpegArgs(
  inputName: string,
  outputName: string,
  preset: CompressionPreset
): string[] {
  // Never upscale: scale=-2:'min(MAX_H,ih)' keeps aspect ratio & forces even width for H.264
  const scaleFilter = `scale=-2:'min(${preset.maxHeight},ih)'`;
  return [
    '-i',
    inputName,
    '-vf',
    scaleFilter,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(preset.crf),
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-c:a',
    'aac',
    '-b:a',
    `${preset.audioBitrateKbps}k`,
    '-ac',
    '2',
    outputName,
  ];
}

export interface CompressionCallbacks {
  onProgress?: (percent: number, stage: string) => void;
  onLog?: (line: string) => void;
}

class LocalCompressionEngine {
  private ffmpeg: FFmpeg | null = null;
  private loadedBlobUrls: string[] = [];
  private isBusy = false;
  private cancelled = false;
  private activeJobId: string | null = null;

  getBusy(): boolean {
    return this.isBusy;
  }

  getActiveJobId(): string | null {
    return this.activeJobId;
  }

  private revokeLoadedBlobUrls(): void {
    for (const url of this.loadedBlobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this.loadedBlobUrls = [];
  }

  private getFfmpegAssetUrls(): { coreAssetUrl: string; wasmAssetUrl: string } {
    const base = import.meta.env.BASE_URL || '/';
    const origin = window.location.origin;
    return {
      coreAssetUrl: new URL(`${base}ffmpeg/ffmpeg-core.js`, origin).href,
      wasmAssetUrl: new URL(`${base}ffmpeg/ffmpeg-core.wasm`, origin).href,
    };
  }

  /**
   * Pre-fetches the self-hosted FFmpeg.wasm core assets into the Service Worker cache
   * so offline compression works even if the user has never compressed before going offline.
   */
  async warmOfflineEngineCache(): Promise<{ ok: boolean; message: string }> {
    try {
      const { coreAssetUrl, wasmAssetUrl } = this.getFfmpegAssetUrls();
      const urls = [coreAssetUrl, wasmAssetUrl];
      for (const u of urls) {
        const res = await fetch(u, { cache: 'default' });
        if (!res.ok) {
          return {
            ok: false,
            message: `Could not cache ${u} (HTTP ${res.status}).`,
          };
        }
        await res.arrayBuffer();
      }
      return {
        ok: true,
        message: 'FFmpeg.wasm engine (~34 MB) verified and cached locally for offline compression.',
      };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? `Unable to cache FFmpeg engine while offline: ${err.message}`
            : 'Unable to cache FFmpeg engine.',
      };
    }
  }

  private async ensureLoaded(onProgress?: (pct: number, stage: string) => void): Promise<FFmpeg> {
    if (this.ffmpeg && this.ffmpeg.loaded) {
      return this.ffmpeg;
    }

    onProgress?.(4, 'Loading local FFmpeg.wasm Web Worker...');
    const instance = new FFmpeg();
    const { coreAssetUrl, wasmAssetUrl } = this.getFfmpegAssetUrls();

    const [coreURL, wasmURL] = await Promise.all([
      toBlobURL(coreAssetUrl, 'text/javascript'),
      toBlobURL(wasmAssetUrl, 'application/wasm'),
    ]);
    this.revokeLoadedBlobUrls();
    this.loadedBlobUrls = [coreURL, wasmURL];

    await instance.load({
      coreURL,
      wasmURL,
    });

    this.ffmpeg = instance;
    return instance;
  }

  async cancelActiveJob(): Promise<void> {
    this.cancelled = true;
    const jobId = this.activeJobId;

    if (this.ffmpeg) {
      try {
        this.ffmpeg.terminate();
      } catch {
        // ignore termination error
      }
      this.ffmpeg = null;
    }
    this.revokeLoadedBlobUrls();

    if (jobId) {
      await db.compressionJobs.update(jobId, {
        status: 'cancelled',
        updatedAt: Date.now(),
        errorMessage: 'Compression cancelled by user. Original video was not modified.',
      });
    }

    this.isBusy = false;
    this.activeJobId = null;
  }

  /**
   * Runs local H.264/AAC compression inside FFmpeg.wasm Web Worker and saves output
   * as a separate compressed file without touching the original file.
   */
  async compressVideo(
    video: VideoRecord,
    presetId: CompressionPresetId,
    callbacks: CompressionCallbacks = {},
    existingJobId?: string
  ): Promise<CompressionJobRecord> {
    if (this.isBusy) {
      throw new Error('Another compression job is already running. Wait or cancel it first.');
    }

    if (!video.originalFileRef) {
      throw new Error('No original local video file exists for this entry.');
    }

    const preset = getPresetById(presetId);
    const now = Date.now();
    const jobId = existingJobId ?? generateId('job');

    const jobRecord: CompressionJobRecord = {
      id: jobId,
      videoId: video.id,
      videoTitle: video.title,
      presetId,
      status: 'running',
      progress: 2,
      inputSize: video.originalFileRef.size,
      outputSize: 0,
      errorMessage: null,
      warningMessage: null,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      completedAt: null,
    };

    if (existingJobId) {
      await db.compressionJobs.put(jobRecord);
    } else {
      await db.compressionJobs.add(jobRecord);
    }

    this.isBusy = true;
    this.cancelled = false;
    this.activeJobId = jobId;

    let inputExt = '.mp4';
    const dotIdx = video.originalFileRef.fileName.lastIndexOf('.');
    if (dotIdx !== -1) {
      const ext = video.originalFileRef.fileName.slice(dotIdx).toLowerCase();
      if (/^\.[a-z0-9]{2,5}$/.test(ext)) inputExt = ext;
    }

    const virtualInput = `input_${jobId}${inputExt}`;
    const virtualOutput = `output_${jobId}.mp4`;

    const handleLog = ({ message }: { message: string }) => {
      callbacks.onLog?.(message);
    };

    const handleProgress = ({ progress }: { progress: number }) => {
      if (this.cancelled) return;
      const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
      // Map encode phase into 15% -> 92%
      const mapped = Math.min(92, Math.max(15, Math.round(15 + clamped * 77)));
      callbacks.onProgress?.(mapped, `Encoding H.264 / AAC (${preset.name})...`);
      void db.compressionJobs.update(jobId, {
        progress: mapped,
        updatedAt: Date.now(),
      });
    };

    try {
      callbacks.onProgress?.(3, 'Reading original video from local storage...');
      const sourceBlob = await storageManager.readFile(video.originalFileRef);
      if (!sourceBlob) {
        throw new Error('Original video file could not be read from local device storage.');
      }

      const ffmpeg = await this.ensureLoaded(callbacks.onProgress);
      if (this.cancelled) {
        throw new DOMException('Cancelled', 'AbortError');
      }

      ffmpeg.on('log', handleLog);
      ffmpeg.on('progress', handleProgress);

      callbacks.onProgress?.(10, 'Loading video into WebAssembly workspace...');
      const inputBytes = new Uint8Array(await sourceBlob.arrayBuffer());
      await ffmpeg.writeFile(virtualInput, inputBytes);

      if (this.cancelled) {
        throw new DOMException('Cancelled', 'AbortError');
      }

      callbacks.onProgress?.(15, `Encoding ${preset.maxHeight}p H.264 + AAC...`);
      const args = buildFfmpegArgs(virtualInput, virtualOutput, preset);
      const exitCode = await ffmpeg.exec(args);

      if (this.cancelled) {
        throw new DOMException('Cancelled', 'AbortError');
      }

      if (exitCode !== 0) {
        throw new Error(
          `FFmpeg exited with code ${exitCode}. The source codec may be incompatible or memory was exhausted.`
        );
      }

      callbacks.onProgress?.(94, 'Saving compressed MP4 to local storage...');
      const rawOut = await ffmpeg.readFile(virtualOutput);
      const outBytes =
        rawOut instanceof Uint8Array
          ? new Uint8Array(rawOut)
          : new TextEncoder().encode(String(rawOut));

      if (outBytes.byteLength < 1024) {
        throw new Error('Compressed output file is unexpectedly empty.');
      }

      const outBlob = new Blob([outBytes], { type: 'video/mp4' });

      // Remove old compressed file if re-compressing with another preset (never touches original!)
      if (video.compressedFileRef) {
        await storageManager.deleteFile(video.compressedFileRef);
      }

      const compressedFileRef = await storageManager.writeFile(outBlob, {
        bucket: 'compressed',
        fileName: `${sanitizeFilename(video.title)}_${preset.id}.mp4`,
        mimeType: 'video/mp4',
      });

      // Clean virtual WASM FS
      try {
        await ffmpeg.deleteFile(virtualInput);
        await ffmpeg.deleteFile(virtualOutput);
      } catch {
        // ignore cleanup error
      }

      const finishedAt = Date.now();
      let warningMessage: string | null = null;
      if (outBlob.size >= sourceBlob.size) {
        warningMessage =
          'The source video was already highly compressed, so the output is not smaller than the original. Both files are kept safely — you can keep using the Original.';
      }

      await db.videos.update(video.id, {
        compressedFileRef,
        compressedSize: outBlob.size,
        compressionPresetUsed: presetId,
        activeVersion: outBlob.size < sourceBlob.size ? 'compressed' : video.activeVersion,
        updatedAt: finishedAt,
      });

      const completedJob: CompressionJobRecord = {
        ...jobRecord,
        status: 'completed',
        progress: 100,
        outputSize: outBlob.size,
        warningMessage,
        updatedAt: finishedAt,
        completedAt: finishedAt,
      };
      await db.compressionJobs.put(completedJob);

      callbacks.onProgress?.(100, 'Compression complete');
      return completedJob;
    } catch (err) {
      const isCancelled =
        this.cancelled || (err instanceof DOMException && err.name === 'AbortError');
      const errMsg = err instanceof Error ? err.message : 'Compression failed unexpectedly.';

      const failedJob: CompressionJobRecord = {
        ...jobRecord,
        status: isCancelled ? 'cancelled' : 'failed',
        errorMessage: isCancelled
          ? 'Compression cancelled by user. Original video is intact.'
          : errMsg,
        updatedAt: Date.now(),
      };
      await db.compressionJobs.put(failedJob);

      // Reset worker if crashed to guarantee a clean next run
      if (!isCancelled && this.ffmpeg) {
        try {
          this.ffmpeg.terminate();
        } catch {
          // ignore
        }
        this.ffmpeg = null;
      }

      throw err;
    } finally {
      if (this.ffmpeg) {
        this.ffmpeg.off('log', handleLog);
        this.ffmpeg.off('progress', handleProgress);
      }
      this.isBusy = false;
      this.activeJobId = null;
    }
  }
}

export const compressionEngine = new LocalCompressionEngine();
