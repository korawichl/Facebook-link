import Dexie, { type EntityTable } from 'dexie';
import type {
  CategoryRecord,
  CompressionJobRecord,
  FileBlobRecord,
  FolderRecord,
  ImportQueueRecord,
  SettingRecord,
  TagRecord,
  VideoRecord,
  VideoTagRecord,
  WatchHistoryRecord,
} from '../types/models';
import { generateId } from '../utils/format';

export const DEFAULT_CATEGORIES: ReadonlyArray<{
  id: string;
  name: string;
  color: string;
}> = [
  { id: 'cat_mathematics', name: 'Mathematics', color: '#3b82f6' },
  { id: 'cat_physics', name: 'Physics', color: '#06b6d4' },
  { id: 'cat_chemistry', name: 'Chemistry', color: '#10b981' },
  { id: 'cat_engineering', name: 'Engineering', color: '#f59e0b' },
  { id: 'cat_programming', name: 'Programming', color: '#6366f1' },
  { id: 'cat_computer_science', name: 'Computer Science', color: '#0ea5e9' },
  { id: 'cat_other', name: 'Other', color: '#64748b' },
];

export const CURRENT_SCHEMA_VERSION = 2;

export class FacebookVideoLearningHubDB extends Dexie {
  videos!: EntityTable<VideoRecord, 'id'>;
  categories!: EntityTable<CategoryRecord, 'id'>;
  folders!: EntityTable<FolderRecord, 'id'>;
  tags!: EntityTable<TagRecord, 'id'>;
  videoTags!: EntityTable<VideoTagRecord, 'id'>;
  watchHistory!: EntityTable<WatchHistoryRecord, 'id'>;
  compressionJobs!: EntityTable<CompressionJobRecord, 'id'>;
  importQueue!: EntityTable<ImportQueueRecord, 'id'>;
  settings!: EntityTable<SettingRecord, 'key'>;
  /**
   * Layer 3 IndexedDB Blob Fallback store.
   * Kept completely separate from `videos` so metadata queries never load large Blobs.
   */
  fileBlobs!: EntityTable<FileBlobRecord, 'key'>;

  constructor(name = 'FacebookVideoLearningHubDB') {
    super(name);

    // Schema v1: Initial core tables
    this.version(1).stores({
      videos:
        'id, categoryId, status, groupName, fileFingerprint, facebookUrl, isFavorite, importDate, lastWatchedAt',
      categories: 'id, &name, isDefault',
      tags: 'id, &name',
      videoTags: 'id, videoId, tagId, &[videoId+tagId]',
      watchHistory: 'id, videoId, watchedAt',
      compressionJobs: 'id, videoId, status, createdAt',
      importQueue: 'id, targetVideoId, status, createdAt',
      settings: 'key',
      fileBlobs: 'key, bucket, updatedAt',
    });

    // Schema v2: Add folders table and folderId index on videos with non-destructive migration
    this.version(2)
      .stores({
        videos:
          'id, categoryId, folderId, status, groupName, fileFingerprint, facebookUrl, isFavorite, importDate, lastWatchedAt',
        categories: 'id, &name, isDefault',
        folders: 'id, categoryId, name, createdAt',
        tags: 'id, &name',
        videoTags: 'id, videoId, tagId, &[videoId+tagId]',
        watchHistory: 'id, videoId, watchedAt',
        compressionJobs: 'id, videoId, status, createdAt',
        importQueue: 'id, targetVideoId, status, createdAt',
        settings: 'key',
        fileBlobs: 'key, bucket, updatedAt',
      })
      .upgrade(async (tx) => {
        await tx
          .table('videos')
          .toCollection()
          .modify((video: Partial<VideoRecord>) => {
            if (video.folderId === undefined) {
              video.folderId = null;
            }
            if (video.activeVersion === undefined) {
              video.activeVersion = video.compressedFileRef ? 'compressed' : 'original';
            }
          });
      });
  }
}

export const db = new FacebookVideoLearningHubDB();

let initPromise: Promise<void> | null = null;

/**
 * Seeds default educational categories and marks any stale `running` compression
 * or `importing` jobs from a previous browser crash/suspension as `interrupted`/`failed`.
 */
export async function initializeDatabase(database: FacebookVideoLearningHubDB = db): Promise<void> {
  if (database === db && initPromise) {
    return initPromise;
  }

  const run = async () => {
    await database.open();

    // Seed default categories if missing (idempotent, duplicate-safe)
    const now = Date.now();
    await database.transaction('rw', database.categories, async () => {
      for (const cat of DEFAULT_CATEGORIES) {
        const byId = await database.categories.get(cat.id);
        const byName = await database.categories.where('name').equals(cat.name).first();
        if (!byId && !byName) {
          await database.categories.add({
            id: cat.id,
            name: cat.name,
            color: cat.color,
            isDefault: true,
            createdAt: now,
          });
        }
      }
    });

    // Recover interrupted compression jobs if the browser closed/suspended mid-encode
    const stuckCompression = await database.compressionJobs
      .where('status')
      .equals('running')
      .toArray();
    if (stuckCompression.length > 0) {
      await database.transaction('rw', database.compressionJobs, async () => {
        for (const job of stuckCompression) {
          await database.compressionJobs.update(job.id, {
            status: 'interrupted',
            updatedAt: now,
            errorMessage:
              'Compression was interrupted when the browser closed or suspended the tab. Your original file is intact — restart the job to run again.',
          });
        }
      });
    }

    // Recover interrupted import jobs
    const stuckImports = await database.importQueue
      .where('status')
      .equals('importing')
      .toArray();
    if (stuckImports.length > 0) {
      await database.transaction('rw', database.importQueue, async () => {
        for (const item of stuckImports) {
          await database.importQueue.update(item.id, {
            status: 'failed',
            updatedAt: now,
            errorMessage: 'Import was interrupted before completion. Please select the video again.',
          });
        }
      });
    }
  };

  if (database === db) {
    initPromise = run().catch((err) => {
      initPromise = null;
      throw err;
    });
    return initPromise;
  }

  return run();
}

export async function getSetting(
  key: string,
  fallback = '',
  database: FacebookVideoLearningHubDB = db
): Promise<string> {
  const row = await database.settings.get(key);
  return row ? row.value : fallback;
}

export async function setSetting(
  key: string,
  value: string,
  database: FacebookVideoLearningHubDB = db
): Promise<void> {
  await database.settings.put({
    key,
    value,
    updatedAt: Date.now(),
  });
}

export async function ensureTagsForVideo(
  videoId: string,
  rawTagNames: string[],
  database: FacebookVideoLearningHubDB = db
): Promise<TagRecord[]> {
  const cleanNames = Array.from(
    new Set(
      rawTagNames
        .map((t) => t.trim().toLowerCase().replace(/^#+/, ''))
        .filter((t) => t.length > 0 && t.length <= 32)
    )
  );

  const attachedTags: TagRecord[] = [];
  const now = Date.now();

  await database.transaction('rw', [database.tags, database.videoTags], async () => {
    // Remove previous links for this video
    await database.videoTags.where('videoId').equals(videoId).delete();

    for (const name of cleanNames) {
      let tag = await database.tags.where('name').equals(name).first();
      if (!tag) {
        tag = { id: generateId('tag'), name, createdAt: now };
        await database.tags.add(tag);
      }
      await database.videoTags.add({
        id: generateId('vt'),
        videoId,
        tagId: tag.id,
      });
      attachedTags.push(tag);
    }
  });

  return attachedTags;
}

export async function getTagsMapForAllVideos(
  database: FacebookVideoLearningHubDB = db
): Promise<Record<string, TagRecord[]>> {
  const [allTags, allLinks] = await Promise.all([
    database.tags.toArray(),
    database.videoTags.toArray(),
  ]);
  const tagById = new Map(allTags.map((t) => [t.id, t]));
  const result: Record<string, TagRecord[]> = {};
  for (const link of allLinks) {
    const tag = tagById.get(link.tagId);
    if (!tag) continue;
    if (!result[link.videoId]) result[link.videoId] = [];
    result[link.videoId].push(tag);
  }
  return result;
}

export async function recordWatchProgress(
  videoId: string,
  positionSeconds: number,
  durationSeconds: number,
  database: FacebookVideoLearningHubDB = db
): Promise<void> {
  const now = Date.now();
  const safePos = Math.max(0, Math.floor(positionSeconds));
  const safeDur = Math.max(0, Math.floor(durationSeconds));

  await database.transaction('rw', [database.videos, database.watchHistory], async () => {
    await database.videos.update(videoId, {
      lastPosition: safePos,
      lastWatchedAt: now,
      updatedAt: now,
    });

    // Keep watchHistory clean by updating recent entry (within 5 min) or adding a new one
    const recent = await database.watchHistory
      .where('videoId')
      .equals(videoId)
      .reverse()
      .sortBy('watchedAt');

    const latest = recent[0];
    if (latest && now - latest.watchedAt < 5 * 60 * 1000) {
      await database.watchHistory.update(latest.id, {
        positionSeconds: safePos,
        durationSeconds: safeDur,
        watchedAt: now,
      });
    } else {
      await database.watchHistory.add({
        id: generateId('wh'),
        videoId,
        positionSeconds: safePos,
        durationSeconds: safeDur,
        watchedAt: now,
      });
    }
  });
}

export async function findDuplicateVideoByFingerprint(
  fingerprint: string,
  database: FacebookVideoLearningHubDB = db
): Promise<VideoRecord | undefined> {
  if (!fingerprint) return undefined;
  return database.videos.where('fileFingerprint').equals(fingerprint).first();
}

export async function findDuplicateVideoByUrl(
  normalizedUrl: string,
  database: FacebookVideoLearningHubDB = db
): Promise<VideoRecord | undefined> {
  if (!normalizedUrl) return undefined;
  return database.videos.where('facebookUrl').equals(normalizedUrl).first();
}
