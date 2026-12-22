import JSZip from 'jszip';
import {
  CURRENT_SCHEMA_VERSION,
  db,
  type FacebookVideoLearningHubDB,
  initializeDatabase,
} from '../db/database';
import type {
  BackupMetadataPayload,
  IntegrityIssue,
  IntegrityReport,
  StorageBackend,
  StorageBucket,
  StorageCapabilities,
  StorageQuotaInfo,
  StoredFileRef,
  VideoRecord,
} from '../types/models';
import { generateId, sanitizeFilename } from '../utils/format';

const BUCKETS: readonly StorageBucket[] = [
  'originals',
  'compressed',
  'thumbnails',
  'temp',
];

const SAFE_IDB_FALLBACK_MAX_BYTES = 250 * 1024 * 1024; // 250 MB safety threshold for IDB Blob fallback
const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB chunks for memory-friendly OPFS streaming

export interface WriteFileOptions {
  bucket: StorageBucket;
  fileName: string;
  mimeType: string;
  key?: string;
  overwrite?: boolean;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export interface BackupRestoreResult {
  categoriesAdded: number;
  foldersAdded: number;
  tagsAdded: number;
  videosAdded: number;
  videosSkippedDuplicates: number;
  watchHistoryAdded: number;
}

function detectPlatformHint(): 'ios' | 'android' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (/iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'ios';
  }
  if (/Android/i.test(ua)) {
    return 'android';
  }
  return 'desktop';
}

function detectStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const mq = window.matchMedia?.('(display-mode: standalone)').matches ?? false;
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return mq || iosStandalone;
}

function safeStorageKey(rawKey: string): string {
  // Prevent directory traversal or unsafe filenames in OPFS
  return rawKey.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
}

/**
 * Local Storage Manager
 * - Layer 1: Dexie / IndexedDB metadata
 * - Layer 2: Origin Private File System (OPFS)
 * - Layer 3: IndexedDB Blob fallback when OPFS is unavailable or non-writable
 */
export class LocalStorageManager {
  private database: FacebookVideoLearningHubDB;
  private capabilitiesCache: StorageCapabilities | null = null;
  private forceFallbackForTest = false;

  constructor(database: FacebookVideoLearningHubDB = db) {
    this.database = database;
  }

  /**
   * Used by diagnostics / automated tests to verify IndexedDB fallback behavior explicitly.
   */
  setForceIndexedDbFallback(force: boolean): void {
    this.forceFallbackForTest = force;
    this.capabilitiesCache = null;
  }

  /**
   * Detects real OPFS write capability (not just API presence) plus storage & media features.
   */
  async detectCapabilities(forceRefresh = false): Promise<StorageCapabilities> {
    if (this.capabilitiesCache && !forceRefresh) {
      return this.capabilitiesCache;
    }

    const indexedDbSupported = typeof indexedDB !== 'undefined';
    const storageEstimateSupported =
      typeof navigator !== 'undefined' &&
      typeof navigator.storage !== 'undefined' &&
      typeof navigator.storage.estimate === 'function';
    const storagePersistSupported =
      typeof navigator !== 'undefined' &&
      typeof navigator.storage !== 'undefined' &&
      typeof navigator.storage.persist === 'function';

    let isPersisted = false;
    if (storagePersistSupported && typeof navigator.storage.persisted === 'function') {
      try {
        isPersisted = await navigator.storage.persisted();
      } catch {
        isPersisted = false;
      }
    }

    let opfsSupported = false;
    let opfsWritable = false;
    let fallbackReason: string | null = null;

    if (this.forceFallbackForTest) {
      fallbackReason = 'IndexedDB Blob fallback forced for compatibility verification.';
    } else if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.getDirectory === 'function'
    ) {
      opfsSupported = true;
      try {
        const root = await navigator.storage.getDirectory();
        const tempDir = await root.getDirectoryHandle('temp', { create: true });
        const probeName = `__opfs_probe_${Date.now()}.tmp`;
        const probeHandle = await tempDir.getFileHandle(probeName, { create: true });
        if (typeof probeHandle.createWritable === 'function') {
          const writable = await probeHandle.createWritable();
          await writable.write(new Uint8Array([1, 2, 3, 4]));
          await writable.close();
          const probeFile = await probeHandle.getFile();
          opfsWritable = probeFile.size === 4;
        } else {
          fallbackReason =
            'OPFS FileSystemFileHandle.createWritable() is not supported by this browser version; using IndexedDB Blob fallback.';
        }
        try {
          await tempDir.removeEntry(probeName);
        } catch {
          // ignore cleanup failure
        }
      } catch (err) {
        opfsWritable = false;
        fallbackReason =
          err instanceof Error
            ? `OPFS unavailable (${err.message}); using IndexedDB Blob fallback.`
            : 'OPFS probe failed; using IndexedDB Blob fallback.';
      }
    } else {
      fallbackReason =
        'Origin Private File System (OPFS) is unavailable in this browser; using IndexedDB Blob fallback.';
    }

    const activeBackend: StorageBackend =
      opfsSupported && opfsWritable ? 'opfs' : 'indexeddb-fallback';

    const navExt = navigator as Navigator & { deviceMemory?: number };

    const caps: StorageCapabilities = {
      activeBackend,
      opfsSupported,
      opfsWritable,
      indexedDbSupported,
      storageEstimateSupported,
      storagePersistSupported,
      isPersisted,
      wasmSupported: typeof WebAssembly === 'object',
      workerSupported: typeof Worker !== 'undefined',
      sharedArrayBufferSupported: typeof SharedArrayBuffer !== 'undefined',
      pictureInPictureSupported:
        typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled),
      deviceMemoryGb: typeof navExt?.deviceMemory === 'number' ? navExt.deviceMemory : null,
      hardwareConcurrency:
        typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
          ? navigator.hardwareConcurrency
          : null,
      platformHint: detectPlatformHint(),
      isStandalonePwa: detectStandalonePwa(),
      fallbackReason,
    };

    this.capabilitiesCache = caps;
    return caps;
  }

  /**
   * Requests browser persistent storage permission where supported.
   */
  async requestPersistentStorage(): Promise<{
    supported: boolean;
    granted: boolean;
  }> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.storage ||
      typeof navigator.storage.persist !== 'function'
    ) {
      return { supported: false, granted: false };
    }
    try {
      const granted = await navigator.storage.persist();
      if (this.capabilitiesCache) {
        this.capabilitiesCache = { ...this.capabilitiesCache, isPersisted: granted };
      }
      return { supported: true, granted };
    } catch {
      return { supported: true, granted: false };
    }
  }

  private async getOpfsBucketDir(bucket: StorageBucket): Promise<FileSystemDirectoryHandle> {
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(bucket, { create: true });
  }

  /**
   * Checks if a file key already exists in the specified bucket & backend.
   */
  async fileExists(bucket: StorageBucket, key: string, backend?: StorageBackend): Promise<boolean> {
    const cleanKey = safeStorageKey(key);
    const caps = await this.detectCapabilities();
    const targetBackend = backend ?? caps.activeBackend;

    if (targetBackend === 'opfs') {
      try {
        const dir = await this.getOpfsBucketDir(bucket);
        await dir.getFileHandle(cleanKey, { create: false });
        return true;
      } catch {
        return false;
      }
    }

    const record = await this.database.fileBlobs.get(`${bucket}/${cleanKey}`);
    return Boolean(record);
  }

  /**
   * Atomic write into OPFS (via temp file + verification) or IndexedDB Blob fallback.
   * Never overwrites an existing key unless `overwrite: true` is explicitly confirmed.
   */
  async writeFile(source: Blob, options: WriteFileOptions): Promise<StoredFileRef> {
    const caps = await this.detectCapabilities();
    const backend = caps.activeBackend;
    const key = safeStorageKey(options.key ?? generateId(options.bucket.slice(0, 4)));

    if (!options.overwrite) {
      const alreadyExists = await this.fileExists(options.bucket, key, backend);
      if (alreadyExists) {
        throw new Error(
          `File "${key}" already exists in ${options.bucket}. Explicit overwrite confirmation is required.`
        );
      }
    }

    // Check storage headroom before writing
    const quota = await this.getQuotaInfo();
    if (quota.supported && quota.availableBytes > 0 && source.size > quota.availableBytes * 0.95) {
      throw new Error(
        `Insufficient local browser storage. Required ~${Math.ceil(source.size / (1024 * 1024))} MB, available ~${Math.floor(quota.availableBytes / (1024 * 1024))} MB.`
      );
    }

    if (backend === 'indexeddb-fallback' && source.size > SAFE_IDB_FALLBACK_MAX_BYTES) {
      throw new Error(
        `Your browser is using the IndexedDB Blob fallback (OPFS unavailable). Files larger than 250 MB are blocked in fallback mode to prevent browser crashes. Try a smaller file or a browser with OPFS support.`
      );
    }

    if (options.signal?.aborted) {
      throw new DOMException('File operation cancelled', 'AbortError');
    }

    if (backend === 'opfs') {
      await this.writeOpfsAtomic(source, options.bucket, key, options.onProgress, options.signal);
    } else {
      options.onProgress?.(15);
      if (options.signal?.aborted) {
        throw new DOMException('File operation cancelled', 'AbortError');
      }
      const arrayBuf = await source.arrayBuffer();
      if (options.signal?.aborted) {
        throw new DOMException('File operation cancelled', 'AbortError');
      }
      await this.database.fileBlobs.put({
        key: `${options.bucket}/${key}`,
        bucket: options.bucket,
        data: arrayBuf,
        size: source.size,
        mimeType: options.mimeType,
        updatedAt: Date.now(),
      });
      options.onProgress?.(100);
    }

    return {
      key,
      bucket: options.bucket,
      backend,
      fileName: sanitizeFilename(options.fileName, `${key}.mp4`),
      mimeType: options.mimeType,
      size: source.size,
      createdAt: Date.now(),
    };
  }

  private async writeOpfsAtomic(
    source: Blob,
    bucket: StorageBucket,
    key: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const tempDir = await this.getOpfsBucketDir('temp');
    const targetDir = await this.getOpfsBucketDir(bucket);
    const tempKey = `${key}_${Date.now()}.tmp`;

    const tempHandle = await tempDir.getFileHandle(tempKey, { create: true });
    const tempWritable = await tempHandle.createWritable();

    let offset = 0;
    const total = Math.max(1, source.size);

    try {
      while (offset < source.size) {
        if (signal?.aborted) {
          throw new DOMException('File import cancelled by user', 'AbortError');
        }
        const nextEnd = Math.min(offset + CHUNK_SIZE, source.size);
        const chunk = await source.slice(offset, nextEnd).arrayBuffer();
        await tempWritable.write(chunk);
        offset = nextEnd;
        // Stage 1: writing temp copy (0% -> 80%)
        onProgress?.(Math.min(80, Math.round((offset / total) * 80)));
      }
      await tempWritable.close();

      // Verify temp file integrity before promoting
      const writtenTemp = await tempHandle.getFile();
      if (writtenTemp.size !== source.size) {
        throw new Error(
          `File write verification failed (expected ${source.size} bytes, wrote ${writtenTemp.size} bytes).`
        );
      }

      // Stage 2: Atomic promote via move() if supported, else verified copy -> remove temp
      const movableHandle = tempHandle as FileSystemFileHandle & {
        move?: (dir: FileSystemDirectoryHandle, newName: string) => Promise<void>;
      };

      if (typeof movableHandle.move === 'function') {
        await movableHandle.move(targetDir, key);
        onProgress?.(100);
      } else {
        const finalHandle = await targetDir.getFileHandle(key, { create: true });
        const finalWritable = await finalHandle.createWritable();
        let copyOffset = 0;
        try {
          while (copyOffset < writtenTemp.size) {
            if (signal?.aborted) {
              throw new DOMException('File import cancelled by user', 'AbortError');
            }
            const nextEnd = Math.min(copyOffset + CHUNK_SIZE, writtenTemp.size);
            const buf = await writtenTemp.slice(copyOffset, nextEnd).arrayBuffer();
            await finalWritable.write(buf);
            copyOffset = nextEnd;
            onProgress?.(80 + Math.round((copyOffset / total) * 20));
          }
          await finalWritable.close();
        } catch (err) {
          try {
            await finalWritable.abort();
          } catch {
            // ignore
          }
          try {
            await targetDir.removeEntry(key);
          } catch {
            // ignore
          }
          throw err;
        }
        try {
          await tempDir.removeEntry(tempKey);
        } catch {
          // ignore
        }
      }
    } catch (err) {
      try {
        await tempWritable.abort();
      } catch {
        // ignore
      }
      try {
        await tempDir.removeEntry(tempKey);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  /**
   * Reads a stored file as a Blob/File from OPFS or IndexedDB fallback.
   */
  async readFile(ref: StoredFileRef): Promise<Blob | null> {
    const cleanKey = safeStorageKey(ref.key);

    if (ref.backend === 'opfs') {
      try {
        const dir = await this.getOpfsBucketDir(ref.bucket);
        const handle = await dir.getFileHandle(cleanKey, { create: false });
        const file = await handle.getFile();
        return file.type ? file : new Blob([file], { type: ref.mimeType });
      } catch {
        // Fallback check in case file was stored in IDB
        const fallback = await this.database.fileBlobs.get(`${ref.bucket}/${cleanKey}`);
        if (!fallback) return null;
        if (fallback.data) {
          return new Blob([fallback.data], { type: fallback.mimeType || ref.mimeType });
        }
        return fallback.blob ?? null;
      }
    }

    const record = await this.database.fileBlobs.get(`${ref.bucket}/${cleanKey}`);
    if (!record) return null;
    if (record.data) {
      return new Blob([record.data], { type: record.mimeType || ref.mimeType });
    }
    return record.blob ?? null;
  }

  /**
   * Deletes a file from OPFS or IndexedDB fallback.
   */
  async deleteFile(ref: StoredFileRef | null): Promise<void> {
    if (!ref) return;
    const cleanKey = safeStorageKey(ref.key);

    if (ref.backend === 'opfs') {
      try {
        const dir = await this.getOpfsBucketDir(ref.bucket);
        await dir.removeEntry(cleanKey);
      } catch {
        // Already absent
      }
    }

    try {
      await this.database.fileBlobs.delete(`${ref.bucket}/${cleanKey}`);
    } catch {
      // Already absent
    }
  }

  /**
   * Returns an Object URL for local playback or thumbnail rendering.
   * Caller MUST call URL.revokeObjectURL(url) when done.
   */
  async createObjectUrl(ref: StoredFileRef | null): Promise<string | null> {
    if (!ref) return null;
    const blob = await this.readFile(ref);
    if (!blob) return null;
    return URL.createObjectURL(blob);
  }

  /**
   * Computes browser storage estimate + per-bucket breakdown.
   */
  async getQuotaInfo(): Promise<StorageQuotaInfo> {
    const caps = await this.detectCapabilities();
    let usageBytes = 0;
    let quotaBytes = 0;
    let supported = false;

    if (caps.storageEstimateSupported) {
      try {
        const est = await navigator.storage.estimate();
        usageBytes = est.usage ?? 0;
        quotaBytes = est.quota ?? 0;
        supported = quotaBytes > 0;
      } catch {
        supported = false;
      }
    }

    const breakdown = await this.calculateBucketBreakdown();
    if (!supported) {
      usageBytes =
        breakdown.originalsBytes +
        breakdown.compressedBytes +
        breakdown.thumbnailsBytes +
        breakdown.tempBytes;
    }

    const availableBytes = Math.max(0, quotaBytes - usageBytes);
    const percentUsed =
      quotaBytes > 0 ? Math.min(100, Math.round((usageBytes / quotaBytes) * 1000) / 10) : 0;

    let level: 'healthy' | 'warning' | 'critical' = 'healthy';
    if (percentUsed >= 90 || (quotaBytes > 0 && availableBytes < 150 * 1024 * 1024)) {
      level = 'critical';
    } else if (percentUsed >= 75 || (quotaBytes > 0 && availableBytes < 400 * 1024 * 1024)) {
      level = 'warning';
    }

    return {
      usageBytes,
      quotaBytes,
      availableBytes,
      percentUsed,
      level,
      supported,
      isPersisted: caps.isPersisted,
      breakdown,
    };
  }

  private async calculateBucketBreakdown(): Promise<StorageQuotaInfo['breakdown']> {
    const breakdown = {
      originalsBytes: 0,
      compressedBytes: 0,
      thumbnailsBytes: 0,
      tempBytes: 0,
      fileCount: 0,
    };

    const caps = await this.detectCapabilities();

    // Count OPFS files if OPFS is available
    if (caps.opfsSupported && caps.opfsWritable) {
      for (const bucket of BUCKETS) {
        try {
          const dir = await this.getOpfsBucketDir(bucket);
          const entries = (
            dir as FileSystemDirectoryHandle & {
              values: () => AsyncIterable<FileSystemHandle>;
            }
          ).values();
          for await (const handle of entries) {
            if (handle.kind === 'file') {
              const file = await (handle as FileSystemFileHandle).getFile();
              breakdown.fileCount += 1;
              if (bucket === 'originals') breakdown.originalsBytes += file.size;
              else if (bucket === 'compressed') breakdown.compressedBytes += file.size;
              else if (bucket === 'thumbnails') breakdown.thumbnailsBytes += file.size;
              else breakdown.tempBytes += file.size;
            }
          }
        } catch {
          // Bucket directory may not exist yet
        }
      }
    }

    // Count IndexedDB fallback blobs
    const idbBlobs = await this.database.fileBlobs.toArray();
    for (const item of idbBlobs) {
      breakdown.fileCount += 1;
      if (item.bucket === 'originals') breakdown.originalsBytes += item.size;
      else if (item.bucket === 'compressed') breakdown.compressedBytes += item.size;
      else if (item.bucket === 'thumbnails') breakdown.thumbnailsBytes += item.size;
      else breakdown.tempBytes += item.size;
    }

    return breakdown;
  }

  /**
   * Scans every video metadata record against local OPFS / IndexedDB files,
   * marks broken video references as `missing_file`, and identifies orphaned or temp files.
   */
  async runIntegrityCheck(): Promise<IntegrityReport> {
    const videos = await this.database.videos.toArray();
    const missingFiles: IntegrityIssue[] = [];
    const referencedKeys = new Set<string>();
    let healthyVideos = 0;

    for (const video of videos) {
      let hasMissingVideoPayload = false;

      const checkRef = async (
        field: 'originalFileRef' | 'compressedFileRef' | 'thumbnailRef',
        ref: StoredFileRef | null
      ) => {
        if (!ref) return;
        referencedKeys.add(`${ref.bucket}/${safeStorageKey(ref.key)}`);
        const exists = await this.fileExists(ref.bucket, ref.key, ref.backend);
        if (!exists) {
          missingFiles.push({
            videoId: video.id,
            title: video.title,
            field,
            key: `${ref.bucket}/${ref.key}`,
            reason: 'Referenced local file is missing from device storage.',
          });
          if (field === 'originalFileRef' || field === 'compressedFileRef') {
            hasMissingVideoPayload = true;
          }
        }
      };

      await checkRef('originalFileRef', video.originalFileRef);
      await checkRef('compressedFileRef', video.compressedFileRef);
      await checkRef('thumbnailRef', video.thumbnailRef);

      if (hasMissingVideoPayload && video.status === 'ready') {
        const hasAnyRemaining =
          (video.originalFileRef &&
            (await this.fileExists(
              video.originalFileRef.bucket,
              video.originalFileRef.key,
              video.originalFileRef.backend
            ))) ||
          (video.compressedFileRef &&
            (await this.fileExists(
              video.compressedFileRef.bucket,
              video.compressedFileRef.key,
              video.compressedFileRef.backend
            )));
        if (!hasAnyRemaining) {
          await this.database.videos.update(video.id, {
            status: 'missing_file',
            updatedAt: Date.now(),
          });
        }
      } else {
        healthyVideos += 1;
      }
    }

    // Find orphaned files & temp files
    const orphanedKeys: string[] = [];
    let tempFilesCount = 0;
    let tempFilesBytes = 0;
    const caps = await this.detectCapabilities();

    if (caps.opfsSupported && caps.opfsWritable) {
      for (const bucket of BUCKETS) {
        try {
          const dir = await this.getOpfsBucketDir(bucket);
          const entries = (
            dir as FileSystemDirectoryHandle & {
              values: () => AsyncIterable<FileSystemHandle>;
            }
          ).values();
          for await (const handle of entries) {
            if (handle.kind !== 'file') continue;
            const file = await (handle as FileSystemFileHandle).getFile();
            const fullKey = `${bucket}/${handle.name}`;
            if (bucket === 'temp') {
              tempFilesCount += 1;
              tempFilesBytes += file.size;
            } else if (!referencedKeys.has(fullKey)) {
              orphanedKeys.push(fullKey);
            }
          }
        } catch {
          // ignore missing dir
        }
      }
    }

    const idbBlobs = await this.database.fileBlobs.toArray();
    for (const item of idbBlobs) {
      if (item.bucket === 'temp') {
        tempFilesCount += 1;
        tempFilesBytes += item.size;
      } else if (!referencedKeys.has(item.key)) {
        orphanedKeys.push(item.key);
      }
    }

    return {
      checkedAt: Date.now(),
      totalVideos: videos.length,
      healthyVideos,
      missingFiles,
      orphanedKeys,
      tempFilesCount,
      tempFilesBytes,
    };
  }

  /**
   * Cleans temporary processing files and optionally removes unreferenced orphaned files.
   */
  async cleanupStorage(includeOrphans = true): Promise<{
    tempRemoved: number;
    orphansRemoved: number;
    bytesFreed: number;
  }> {
    let tempRemoved = 0;
    let orphansRemoved = 0;
    let bytesFreed = 0;

    const caps = await this.detectCapabilities();

    // 1. Clean temp directory in OPFS
    if (caps.opfsSupported && caps.opfsWritable) {
      try {
        const tempDir = await this.getOpfsBucketDir('temp');
        const entries = (
          tempDir as FileSystemDirectoryHandle & {
            values: () => AsyncIterable<FileSystemHandle>;
          }
        ).values();
        const names: string[] = [];
        for await (const handle of entries) {
          if (handle.kind === 'file') {
            const file = await (handle as FileSystemFileHandle).getFile();
            bytesFreed += file.size;
            names.push(handle.name);
          }
        }
        for (const name of names) {
          await tempDir.removeEntry(name);
          tempRemoved += 1;
        }
      } catch {
        // ignore
      }
    }

    // Clean temp in IDB fallback
    const idbTemps = await this.database.fileBlobs.where('bucket').equals('temp').toArray();
    for (const item of idbTemps) {
      bytesFreed += item.size;
      await this.database.fileBlobs.delete(item.key);
      tempRemoved += 1;
    }

    // 2. Clean orphaned files (never touches referenced originals/compressed/thumbnails)
    if (includeOrphans) {
      const report = await this.runIntegrityCheck();
      for (const fullKey of report.orphanedKeys) {
        const [bucket, ...rest] = fullKey.split('/');
        const name = rest.join('/');
        if (!bucket || !name) continue;
        if (caps.opfsSupported && caps.opfsWritable) {
          try {
            const dir = await this.getOpfsBucketDir(bucket as StorageBucket);
            const handle = await dir.getFileHandle(name);
            const file = await handle.getFile();
            bytesFreed += file.size;
            await dir.removeEntry(name);
            orphansRemoved += 1;
            continue;
          } catch {
            // maybe in IDB
          }
        }
        const idbRec = await this.database.fileBlobs.get(fullKey);
        if (idbRec) {
          bytesFreed += idbRec.size;
          await this.database.fileBlobs.delete(fullKey);
          orphansRemoved += 1;
        }
      }
    }

    return { tempRemoved, orphansRemoved, bytesFreed };
  }

  /**
   * Exports all local metadata as a JSON file through the browser's native download interface.
   */
  async buildMetadataBackup(): Promise<BackupMetadataPayload> {
    const [categories, folders, tags, videoTags, videos, watchHistory, settings] =
      await Promise.all([
        this.database.categories.toArray(),
        this.database.folders.toArray(),
        this.database.tags.toArray(),
        this.database.videoTags.toArray(),
        this.database.videos.toArray(),
        this.database.watchHistory.toArray(),
        this.database.settings.toArray(),
      ]);

    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      app: 'facebook-video-learning-hub',
      exportedAt: new Date().toISOString(),
      notice:
        'Local metadata backup from Facebook Video Learning Hub. Video binary files are stored separately on your device and must be exported individually or as a ZIP collection.',
      categories,
      folders,
      tags,
      videoTags,
      videos,
      watchHistory,
      settings,
    };
  }

  triggerBrowserDownload(blob: Blob, fileName: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = sanitizeFilename(fileName);
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async exportMetadataJson(): Promise<void> {
    const payload = await this.buildMetadataBackup();
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const stamp = new Date().toISOString().slice(0, 10);
    this.triggerBrowserDownload(blob, `fb-video-learning-hub-backup-${stamp}.json`);
  }

  /**
   * Restores metadata from a previously exported JSON backup without wiping existing videos.
   * Restored videos whose local files are absent on this device are cleanly marked `link_only` or `missing_file`.
   */
  async restoreMetadataJson(rawJsonText: string): Promise<BackupRestoreResult> {
    let parsed: BackupMetadataPayload;
    try {
      parsed = JSON.parse(rawJsonText) as BackupMetadataPayload;
    } catch {
      throw new Error('Backup file is not valid JSON.');
    }

    if (parsed.app !== 'facebook-video-learning-hub' || !Array.isArray(parsed.videos)) {
      throw new Error('Unrecognized backup format. Select a Facebook Video Learning Hub JSON backup.');
    }

    const result: BackupRestoreResult = {
      categoriesAdded: 0,
      foldersAdded: 0,
      tagsAdded: 0,
      videosAdded: 0,
      videosSkippedDuplicates: 0,
      watchHistoryAdded: 0,
    };

    // Pre-check local binary existence outside the IndexedDB transaction
    // (avoids auto-committing IDB transactions across OPFS async calls on Chrome/Safari)
    const videoFilePresence = new Map<string, { hasOrig: boolean; hasComp: boolean }>();
    for (const video of parsed.videos ?? []) {
      const hasOrig = video.originalFileRef
        ? await this.fileExists(
            video.originalFileRef.bucket,
            video.originalFileRef.key,
            video.originalFileRef.backend
          )
        : false;
      const hasComp = video.compressedFileRef
        ? await this.fileExists(
            video.compressedFileRef.bucket,
            video.compressedFileRef.key,
            video.compressedFileRef.backend
          )
        : false;
      videoFilePresence.set(video.id, { hasOrig, hasComp });
    }

    await this.database.transaction(
      'rw',
      [
        this.database.categories,
        this.database.folders,
        this.database.tags,
        this.database.videoTags,
        this.database.videos,
        this.database.watchHistory,
      ],
      async () => {
        for (const cat of parsed.categories ?? []) {
          const exists =
            (await this.database.categories.get(cat.id)) ||
            (await this.database.categories.where('name').equals(cat.name).first());
          if (!exists) {
            await this.database.categories.add(cat);
            result.categoriesAdded += 1;
          }
        }

        for (const folder of parsed.folders ?? []) {
          const exists = await this.database.folders.get(folder.id);
          if (!exists) {
            await this.database.folders.add(folder);
            result.foldersAdded += 1;
          }
        }

        for (const tag of parsed.tags ?? []) {
          const exists =
            (await this.database.tags.get(tag.id)) ||
            (await this.database.tags.where('name').equals(tag.name).first());
          if (!exists) {
            await this.database.tags.add(tag);
            result.tagsAdded += 1;
          }
        }

        for (const video of parsed.videos ?? []) {
          const existsById = await this.database.videos.get(video.id);
          const existsByUrl = video.facebookUrl
            ? await this.database.videos.where('facebookUrl').equals(video.facebookUrl).first()
            : undefined;
          if (existsById || existsByUrl) {
            result.videosSkippedDuplicates += 1;
            continue;
          }

          const presence = videoFilePresence.get(video.id) ?? { hasOrig: false, hasComp: false };
          const restoredStatus =
            presence.hasOrig || presence.hasComp
              ? 'ready'
              : video.facebookUrl
                ? 'link_only'
                : 'missing_file';

          await this.database.videos.add({
            ...video,
            folderId: video.folderId ?? null,
            status: restoredStatus,
            originalFileRef: presence.hasOrig ? video.originalFileRef : null,
            compressedFileRef: presence.hasComp ? video.compressedFileRef : null,
            thumbnailRef: null,
          });
          result.videosAdded += 1;
        }

        for (const vt of parsed.videoTags ?? []) {
          const exists = await this.database.videoTags
            .where('[videoId+tagId]')
            .equals([vt.videoId, vt.tagId])
            .first();
          if (!exists) {
            await this.database.videoTags.add(vt);
          }
        }

        for (const wh of parsed.watchHistory ?? []) {
          const exists = await this.database.watchHistory.get(wh.id);
          if (!exists) {
            await this.database.watchHistory.add(wh);
            result.watchHistoryAdded += 1;
          }
        }
      }
    );

    return result;
  }

  /**
   * Exports a single video file (compressed or original) through native browser download.
   */
  async exportSingleVideo(
    video: VideoRecord,
    version: 'compressed' | 'original' = 'compressed'
  ): Promise<void> {
    const ref =
      version === 'compressed' && video.compressedFileRef
        ? video.compressedFileRef
        : video.originalFileRef ?? video.compressedFileRef;
    if (!ref) {
      throw new Error('No local video file is attached to this entry.');
    }
    const blob = await this.readFile(ref);
    if (!blob) {
      throw new Error('Local video file could not be read from device storage.');
    }
    const ext = ref.fileName.includes('.') ? ref.fileName.slice(ref.fileName.lastIndexOf('.')) : '.mp4';
    const suffix = ref.bucket === 'compressed' ? '-compressed' : '';
    this.triggerBrowserDownload(blob, `${sanitizeFilename(video.title)}${suffix}${ext}`);
  }

  /**
   * Exports a selected collection of videos + metadata manifest as a ZIP archive.
   * Enforces a mobile RAM safety limit (400 MB uncompressed total).
   */
  async exportCollectionZip(
    videos: VideoRecord[],
    onProgress?: (percent: number) => void
  ): Promise<{ includedCount: number; skippedCount: number }> {
    const MAX_ZIP_BYTES = 400 * 1024 * 1024;
    let totalBytes = 0;
    const filesToPack: Array<{ video: VideoRecord; ref: StoredFileRef }> = [];

    for (const v of videos) {
      const ref =
        v.activeVersion === 'compressed' && v.compressedFileRef
          ? v.compressedFileRef
          : v.originalFileRef ?? v.compressedFileRef;
      if (ref) {
        totalBytes += ref.size;
        filesToPack.push({ video: v, ref });
      }
    }

    if (totalBytes > MAX_ZIP_BYTES) {
      throw new Error(
        `Selected collection is ~${Math.round(totalBytes / (1024 * 1024))} MB, which exceeds the safe 400 MB browser ZIP memory limit on mobile devices. Export fewer videos at a time or export files individually.`
      );
    }

    const zip = new JSZip();
    const manifest = await this.buildMetadataBackup();
    manifest.videos = videos;
    zip.file('metadata.json', JSON.stringify(manifest, null, 2));

    let includedCount = 0;
    let skippedCount = videos.length - filesToPack.length;

    for (let i = 0; i < filesToPack.length; i++) {
      const { video, ref } = filesToPack[i];
      const blob = await this.readFile(ref);
      if (!blob) {
        skippedCount += 1;
        continue;
      }
      const ext = ref.fileName.includes('.') ? ref.fileName.slice(ref.fileName.lastIndexOf('.')) : '.mp4';
      zip.file(`videos/${sanitizeFilename(video.title)}_${video.id.slice(-6)}${ext}`, blob, {
        compression: 'STORE', // Videos are already compressed; STORE saves CPU & battery!
      });
      includedCount += 1;
      onProgress?.(Math.round(((i + 1) / Math.max(1, filesToPack.length)) * 60));
    }

    const zipBlob = await zip.generateAsync(
      { type: 'blob', compression: 'STORE' },
      (meta) => {
        onProgress?.(60 + Math.round(meta.percent * 0.4));
      }
    );

    const stamp = new Date().toISOString().slice(0, 10);
    this.triggerBrowserDownload(zipBlob, `fb-learning-hub-collection-${stamp}.zip`);
    return { includedCount, skippedCount };
  }

  /**
   * Permanently deletes ALL local OPFS files, IndexedDB records, and re-seeds default categories.
   */
  async clearAllLocalData(): Promise<void> {
    const caps = await this.detectCapabilities();
    if (caps.opfsSupported && caps.opfsWritable) {
      try {
        const root = await navigator.storage.getDirectory();
        for (const bucket of BUCKETS) {
          try {
            await root.removeEntry(bucket, { recursive: true });
          } catch {
            // already removed
          }
        }
      } catch {
        // ignore
      }
    }

    await this.database.transaction(
      'rw',
      [
        this.database.videos,
        this.database.categories,
        this.database.folders,
        this.database.tags,
        this.database.videoTags,
        this.database.watchHistory,
        this.database.compressionJobs,
        this.database.importQueue,
        this.database.settings,
        this.database.fileBlobs,
      ],
      async () => {
        await Promise.all([
          this.database.videos.clear(),
          this.database.categories.clear(),
          this.database.folders.clear(),
          this.database.tags.clear(),
          this.database.videoTags.clear(),
          this.database.watchHistory.clear(),
          this.database.compressionJobs.clear(),
          this.database.importQueue.clear(),
          this.database.settings.clear(),
          this.database.fileBlobs.clear(),
        ]);
      }
    );

    await initializeDatabase(this.database);
  }
}

export const storageManager = new LocalStorageManager(db);
