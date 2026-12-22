import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import {
  DEFAULT_CATEGORIES,
  FacebookVideoLearningHubDB,
  initializeDatabase,
  recordWatchProgress,
} from '../db/database';
import {
  buildFfmpegArgs,
  COMPRESSION_PRESETS,
  evaluateCompressionSafety,
  getPresetById,
} from '../services/compressionEngine';
import { LocalStorageManager } from '../storage/storageManager';
import type { StorageCapabilities, StorageQuotaInfo, VideoRecord } from '../types/models';
import { validateFacebookUrl } from '../utils/facebookUrl';
import { computeFastFileFingerprint, validateVideoFile } from '../utils/videoProbe';

describe('Facebook URL validation', () => {
  it('accepts all required Facebook URL patterns', () => {
    const validUrls = [
      'https://www.facebook.com/groups/mathstudy/posts/123456789/',
      'https://m.facebook.com/watch/?v=99887766',
      'https://www.facebook.com/share/v/1AbCdEfGh/',
      'https://www.facebook.com/reel/5566778899/',
      'https://www.facebook.com/permalink.php?story_fbid=123&id=456',
      'https://fb.watch/xyz12345/',
    ];
    for (const u of validUrls) {
      const res = validateFacebookUrl(u);
      expect(res.valid).toBe(true);
      expect(res.normalizedUrl.startsWith('https://')).toBe(true);
    }
  });

  it('flags facebook.com/groups/ links as likely private groups', () => {
    const res = validateFacebookUrl('https://www.facebook.com/groups/physics-101/posts/999');
    expect(res.valid).toBe(true);
    expect(res.linkType).toBe('group');
    expect(res.likelyPrivateGroup).toBe(true);
    expect(res.groupHint).toBe('physics 101');
  });

  it('rejects non-Facebook domains and unsafe protocols', () => {
    expect(validateFacebookUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateFacebookUrl('https://youtube.com/watch?v=123').valid).toBe(false);
    expect(validateFacebookUrl('https://facebook.com/settings').valid).toBe(false);
  });
});

describe('Video file validation & fast duplicate fingerprinting', () => {
  it('accepts MP4, MOV, WEBM, MKV and rejects non-video files', () => {
    const mp4 = new File([new Uint8Array(1024)], 'lecture.mp4', { type: 'video/mp4' });
    const mkv = new File([new Uint8Array(1024)], 'lesson.mkv', { type: '' });
    const txt = new File([new Uint8Array(128)], 'notes.txt', { type: 'text/plain' });

    expect(validateVideoFile(mp4).valid).toBe(true);
    const mkvRes = validateVideoFile(mkv);
    expect(mkvRes.valid).toBe(true);
    expect(mkvRes.warning).toContain('MKV');
    expect(validateVideoFile(txt).valid).toBe(false);
  });

  it('produces identical fingerprints for identical blobs and different ones for modified blobs', async () => {
    const a = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: 'video/mp4' });
    const b = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6])], { type: 'video/mp4' });
    const c = new Blob([new Uint8Array([1, 2, 3, 4, 5, 9])], { type: 'video/mp4' });

    const fa = await computeFastFileFingerprint(a);
    const fb = await computeFastFileFingerprint(b);
    const fc = await computeFastFileFingerprint(c);

    expect(fa).toBe(fb);
    expect(fa).not.toBe(fc);
  });
});

describe('Dexie DB initialization, recovery & LocalStorageManager fallback', () => {
  let testDb: FacebookVideoLearningHubDB;
  let manager: LocalStorageManager;

  beforeEach(async () => {
    testDb = new FacebookVideoLearningHubDB(`TestDB_${Date.now()}_${Math.random()}`);
    await initializeDatabase(testDb);
    manager = new LocalStorageManager(testDb);
    manager.setForceIndexedDbFallback(true);
  });

  it('seeds all 7 default educational categories without duplicates', async () => {
    const cats = await testDb.categories.toArray();
    expect(cats.length).toBe(DEFAULT_CATEGORIES.length);
    const names = cats.map((c) => c.name);
    expect(names).toContain('Mathematics');
    expect(names).toContain('Physics');
    expect(names).toContain('Computer Science');
  });

  it('recovers interrupted running compression jobs on startup', async () => {
    const now = Date.now();
    await testDb.compressionJobs.add({
      id: 'job_stuck',
      videoId: 'vid_1',
      videoTitle: 'Calculus Lecture',
      presetId: 'balanced',
      status: 'running',
      progress: 45,
      inputSize: 50_000_000,
      outputSize: 0,
      errorMessage: null,
      warningMessage: null,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      completedAt: null,
    });

    await initializeDatabase(testDb);
    const recovered = await testDb.compressionJobs.get('job_stuck');
    expect(recovered?.status).toBe('interrupted');
    expect(recovered?.errorMessage).toContain('interrupted');
  });

  it('stores, reads, verifies integrity, and prevents accidental overwrites in IndexedDB fallback mode', async () => {
    const caps = await manager.detectCapabilities(true);
    expect(caps.activeBackend).toBe('indexeddb-fallback');

    const payload = new Blob([new Uint8Array([10, 20, 30, 40, 50])], { type: 'video/mp4' });
    const ref = await manager.writeFile(payload, {
      bucket: 'originals',
      key: 'lecture_1',
      fileName: 'lecture_1.mp4',
      mimeType: 'video/mp4',
    });

    expect(ref.backend).toBe('indexeddb-fallback');
    expect(ref.size).toBe(5);

    // Must refuse overwrite without explicit confirmation
    await expect(
      manager.writeFile(payload, {
        bucket: 'originals',
        key: 'lecture_1',
        fileName: 'lecture_1.mp4',
        mimeType: 'video/mp4',
      })
    ).rejects.toThrow(/already exists/i);

    const readBack = await manager.readFile(ref);
    expect(readBack?.size).toBe(5);

    // Attach to a video and verify integrity check + JSON backup/restore
    const now = Date.now();
    const video: VideoRecord = {
      id: 'vid_test_1',
      title: 'Linear Algebra Week 1',
      description: 'Eigenvalues',
      facebookUrl: 'https://www.facebook.com/groups/linalg/posts/101',
      facebookLinkType: 'group',
      isPrivateGroupLink: true,
      groupName: 'Linear Algebra Group',
      categoryId: 'cat_mathematics',
      folderId: null,
      status: 'ready',
      originalFileRef: ref,
      compressedFileRef: null,
      thumbnailRef: null,
      activeVersion: 'original',
      originalSize: 5,
      compressedSize: 0,
      duration: 600,
      width: 1280,
      height: 720,
      mimeType: 'video/mp4',
      fileFingerprint: 'fp_1',
      isFavorite: true,
      importDate: now,
      updatedAt: now,
      lastWatchedAt: null,
      lastPosition: 0,
      compressionPresetUsed: null,
    };
    await testDb.videos.add(video);
    await recordWatchProgress('vid_test_1', 142, 600, testDb);

    const updated = await testDb.videos.get('vid_test_1');
    expect(updated?.lastPosition).toBe(142);

    const report = await manager.runIntegrityCheck();
    expect(report.healthyVideos).toBe(1);
    expect(report.missingFiles.length).toBe(0);

    // Export JSON and restore into a brand new DB
    const backup = await manager.buildMetadataBackup();
    const secondDb = new FacebookVideoLearningHubDB(`TestRestore_${Date.now()}`);
    await initializeDatabase(secondDb);
    const secondManager = new LocalStorageManager(secondDb);
    secondManager.setForceIndexedDbFallback(true);

    const restoreRes = await secondManager.restoreMetadataJson(JSON.stringify(backup));
    expect(restoreRes.videosAdded).toBe(1);
    const restoredVideo = await secondDb.videos.get('vid_test_1');
    // Since binary isn't on the fresh device, status should gracefully downgrade to link_only
    expect(restoredVideo?.status).toBe('link_only');
    expect(restoredVideo?.lastPosition).toBe(142);
  });
});

describe('Compression presets & mobile safety protection', () => {
  it('defines all 4 required presets with no-upscale H.264/AAC args', () => {
    expect(COMPRESSION_PRESETS).toHaveLength(4);
    const pA = getPresetById('ultra_small');
    const pB = getPresetById('small');
    const pC = getPresetById('balanced');
    const pD = getPresetById('high_quality');

    expect([pA.maxHeight, pA.crf, pA.audioBitrateKbps]).toEqual([480, 29, 64]);
    expect([pB.maxHeight, pB.crf, pB.audioBitrateKbps]).toEqual([720, 28, 96]);
    expect([pC.maxHeight, pC.crf, pC.audioBitrateKbps]).toEqual([720, 25, 128]);
    expect([pD.maxHeight, pD.crf, pD.audioBitrateKbps]).toEqual([1080, 23, 128]);

    const args = buildFfmpegArgs('in.mp4', 'out.mp4', pC);
    expect(args).toContain("scale=-2:'min(720,ih)'");
    expect(args).toContain('libx264');
    expect(args).toContain('aac');
    expect(args).toContain('128k');
  });

  it('blocks compression when estimated temp space exceeds available storage quota', () => {
    const fakeVideo = {
      id: 'v1',
      originalSize: 400 * 1024 * 1024,
      duration: 600,
      originalFileRef: {
        key: 'k1',
        bucket: 'originals',
        backend: 'opfs',
        fileName: 'big.mp4',
        mimeType: 'video/mp4',
        size: 400 * 1024 * 1024,
        createdAt: 0,
      },
    } as VideoRecord;

    const fakeCaps = {
      wasmSupported: true,
      workerSupported: true,
      platformHint: 'ios',
      deviceMemoryGb: 4,
    } as StorageCapabilities;

    const tightQuota: StorageQuotaInfo = {
      usageBytes: 900 * 1024 * 1024,
      quotaBytes: 1000 * 1024 * 1024,
      availableBytes: 100 * 1024 * 1024,
      percentUsed: 90,
      level: 'critical',
      supported: true,
      isPersisted: false,
      breakdown: {
        originalsBytes: 0,
        compressedBytes: 0,
        thumbnailsBytes: 0,
        tempBytes: 0,
        fileCount: 0,
      },
    };

    const result = evaluateCompressionSafety(
      fakeVideo,
      getPresetById('balanced'),
      fakeCaps,
      tightQuota
    );
    expect(result.canProceed).toBe(false);
    expect(result.riskLevel).toBe('blocked');
  });
});
