import {
  db,
  ensureTagsForVideo,
  findDuplicateVideoByFingerprint,
  findDuplicateVideoByUrl,
} from '../db/database';
import { storageManager } from '../storage/storageManager';
import type { VideoRecord } from '../types/models';
import { validateFacebookUrl } from '../utils/facebookUrl';
import { generateId } from '../utils/format';
import {
  computeFastFileFingerprint,
  probeVideoMetadata,
  validateVideoFile,
} from '../utils/videoProbe';

export interface CreateLinkInput {
  facebookUrl: string;
  title: string;
  groupName: string;
  categoryId: string;
  folderId?: string | null;
  description: string;
  tags: string[];
  isPrivateGroupLink: boolean;
}

export interface ImportVideoOptions {
  file: File;
  targetVideoId?: string | null;
  title?: string;
  groupName?: string;
  categoryId?: string;
  folderId?: string | null;
  description?: string;
  tags?: string[];
  allowDuplicate?: boolean;
  onProgress?: (percent: number, stage: string) => void;
  signal?: AbortSignal;
}

export interface ImportVideoResult {
  video: VideoRecord;
  warning?: string;
}

export async function createFacebookLinkEntry(input: CreateLinkInput): Promise<VideoRecord> {
  const validation = validateFacebookUrl(input.facebookUrl);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Invalid Facebook URL.');
  }

  const existing = await findDuplicateVideoByUrl(validation.normalizedUrl);
  if (existing) {
    throw new Error(
      `This Facebook link is already saved as "${existing.title}". Open it from your inbox or library to edit or attach a video file.`
    );
  }

  const now = Date.now();
  const id = generateId('vid');
  const title =
    input.title.trim() ||
    (validation.groupHint
      ? `${validation.groupHint} Study Video`
      : 'Saved Facebook Learning Video');

  const record: VideoRecord = {
    id,
    title,
    description: input.description.trim(),
    facebookUrl: validation.normalizedUrl,
    facebookLinkType: validation.linkType,
    isPrivateGroupLink: input.isPrivateGroupLink || validation.likelyPrivateGroup,
    groupName: input.groupName.trim() || validation.groupHint,
    categoryId: input.categoryId || 'cat_other',
    folderId: input.folderId ?? null,
    status: 'link_only',
    originalFileRef: null,
    compressedFileRef: null,
    thumbnailRef: null,
    activeVersion: 'original',
    originalSize: 0,
    compressedSize: 0,
    duration: 0,
    width: 0,
    height: 0,
    mimeType: '',
    fileFingerprint: '',
    isFavorite: false,
    importDate: now,
    updatedAt: now,
    lastWatchedAt: null,
    lastPosition: 0,
    compressionPresetUsed: null,
  };

  await db.videos.add(record);
  if (input.tags.length > 0) {
    await ensureTagsForVideo(id, input.tags);
  }

  return record;
}

export async function importLocalVideoFile(
  options: ImportVideoOptions
): Promise<ImportVideoResult> {
  const { file, signal, onProgress } = options;
  const validation = validateVideoFile(file);
  if (!validation.valid) {
    throw new Error(validation.error ?? 'Unsupported video file.');
  }

  const queueId = generateId('imp');
  const now = Date.now();
  await db.importQueue.add({
    id: queueId,
    targetVideoId: options.targetVideoId ?? null,
    fileName: file.name,
    fileSize: file.size,
    mimeType: validation.normalizedMimeType,
    status: 'importing',
    progress: 5,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  });

  try {
    onProgress?.(8, 'Checking duplicate fingerprint...');
    const fingerprint = await computeFastFileFingerprint(file);

    if (signal?.aborted) {
      throw new DOMException('Import cancelled', 'AbortError');
    }

    if (!options.allowDuplicate) {
      const duplicate = await findDuplicateVideoByFingerprint(fingerprint);
      if (duplicate && duplicate.id !== options.targetVideoId) {
        throw new Error(
          `DUPLICATE_DETECTED:${duplicate.id}:${duplicate.title}`
        );
      }
    }

    onProgress?.(18, 'Reading video duration, resolution & thumbnail...');
    const probed = await probeVideoMetadata(file);

    if (signal?.aborted) {
      throw new DOMException('Import cancelled', 'AbortError');
    }

    onProgress?.(25, 'Copying video into local device storage...');
    const originalFileRef = await storageManager.writeFile(file, {
      bucket: 'originals',
      fileName: file.name,
      mimeType: validation.normalizedMimeType,
      onProgress: (copyPct) => {
        const mapped = 25 + Math.round(copyPct * 0.65);
        onProgress?.(mapped, 'Copying video into local device storage...');
        void db.importQueue.update(queueId, { progress: mapped, updatedAt: Date.now() });
      },
      signal,
    });

    let thumbnailRef = null;
    if (probed.thumbnailBlob) {
      onProgress?.(92, 'Saving local thumbnail...');
      try {
        thumbnailRef = await storageManager.writeFile(probed.thumbnailBlob, {
          bucket: 'thumbnails',
          fileName: `${originalFileRef.key}.jpg`,
          mimeType: 'image/jpeg',
        });
      } catch {
        // Non-fatal: video still plays without thumbnail
      }
    }

    onProgress?.(96, 'Saving metadata to IndexedDB...');
    const finishTime = Date.now();
    let finalRecord: VideoRecord;

    if (options.targetVideoId) {
      const existing = await db.videos.get(options.targetVideoId);
      if (!existing) {
        throw new Error('Target Facebook link entry no longer exists.');
      }

      // Never overwrite an existing original without removing old reference cleanly
      if (existing.originalFileRef) {
        await storageManager.deleteFile(existing.originalFileRef);
      }
      if (existing.thumbnailRef && thumbnailRef) {
        await storageManager.deleteFile(existing.thumbnailRef);
      }

      const patch: Partial<VideoRecord> = {
        status: 'ready',
        originalFileRef,
        thumbnailRef: thumbnailRef ?? existing.thumbnailRef,
        activeVersion: existing.compressedFileRef ? existing.activeVersion : 'original',
        originalSize: file.size,
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        mimeType: validation.normalizedMimeType,
        fileFingerprint: fingerprint,
        updatedAt: finishTime,
      };
      if (options.title?.trim()) patch.title = options.title.trim();
      if (options.groupName?.trim()) patch.groupName = options.groupName.trim();
      if (options.categoryId) patch.categoryId = options.categoryId;
      if (options.folderId !== undefined) patch.folderId = options.folderId;
      if (options.description !== undefined && options.description.trim()) {
        patch.description = options.description.trim();
      }

      await db.videos.update(existing.id, patch);
      if (options.tags && options.tags.length > 0) {
        await ensureTagsForVideo(existing.id, options.tags);
      }
      finalRecord = (await db.videos.get(existing.id))!;
    } else {
      const cleanDefaultTitle = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ').trim();
      finalRecord = {
        id: generateId('vid'),
        title: options.title?.trim() || cleanDefaultTitle || 'Imported Study Video',
        description: options.description?.trim() || '',
        facebookUrl: '',
        facebookLinkType: 'none',
        isPrivateGroupLink: false,
        groupName: options.groupName?.trim() || '',
        categoryId: options.categoryId || 'cat_other',
        folderId: options.folderId ?? null,
        status: 'ready',
        originalFileRef,
        compressedFileRef: null,
        thumbnailRef,
        activeVersion: 'original',
        originalSize: file.size,
        compressedSize: 0,
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        mimeType: validation.normalizedMimeType,
        fileFingerprint: fingerprint,
        isFavorite: false,
        importDate: finishTime,
        updatedAt: finishTime,
        lastWatchedAt: null,
        lastPosition: 0,
        compressionPresetUsed: null,
      };

      await db.videos.add(finalRecord);
      if (options.tags && options.tags.length > 0) {
        await ensureTagsForVideo(finalRecord.id, options.tags);
      }
    }

    await db.importQueue.update(queueId, {
      status: 'completed',
      progress: 100,
      targetVideoId: finalRecord.id,
      updatedAt: Date.now(),
    });
    onProgress?.(100, 'Complete');

    return {
      video: finalRecord,
      warning: validation.warning,
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    const message = err instanceof Error ? err.message : 'Unknown import error';
    await db.importQueue.update(queueId, {
      status: isAbort ? 'cancelled' : 'failed',
      errorMessage: isAbort ? 'Cancelled by user' : message,
      updatedAt: Date.now(),
    });
    throw err;
  }
}

export async function deleteVideoEntry(videoId: string): Promise<void> {
  const video = await db.videos.get(videoId);
  if (!video) return;

  await Promise.all([
    storageManager.deleteFile(video.originalFileRef),
    storageManager.deleteFile(video.compressedFileRef),
    storageManager.deleteFile(video.thumbnailRef),
  ]);

  await db.transaction(
    'rw',
    [db.videos, db.videoTags, db.watchHistory, db.compressionJobs],
    async () => {
      await db.videos.delete(videoId);
      await db.videoTags.where('videoId').equals(videoId).delete();
      await db.watchHistory.where('videoId').equals(videoId).delete();
      await db.compressionJobs.where('videoId').equals(videoId).delete();
    }
  );
}

/**
 * Deletes only the original file AFTER user explicit confirmation when a compressed copy exists.
 * Never called automatically.
 */
export async function deleteOriginalKeepCompressed(videoId: string): Promise<void> {
  const video = await db.videos.get(videoId);
  if (!video) return;
  if (!video.compressedFileRef) {
    throw new Error('Cannot remove original file because no compressed copy exists.');
  }
  await storageManager.deleteFile(video.originalFileRef);
  await db.videos.update(videoId, {
    originalFileRef: null,
    originalSize: 0,
    activeVersion: 'compressed',
    updatedAt: Date.now(),
  });
}

export async function deleteCompressedKeepOriginal(videoId: string): Promise<void> {
  const video = await db.videos.get(videoId);
  if (!video) return;
  if (!video.originalFileRef) {
    throw new Error('Cannot remove compressed file because no original copy exists.');
  }
  await storageManager.deleteFile(video.compressedFileRef);
  await db.videos.update(videoId, {
    compressedFileRef: null,
    compressedSize: 0,
    compressionPresetUsed: null,
    activeVersion: 'original',
    updatedAt: Date.now(),
  });
}
