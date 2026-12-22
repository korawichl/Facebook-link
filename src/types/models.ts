export type StorageBackend = 'opfs' | 'indexeddb-fallback';

export type StorageBucket = 'originals' | 'compressed' | 'thumbnails' | 'temp';

export type VideoStatus =
  | 'link_only' // Saved Facebook URL waiting for an authorized local video file
  | 'importing'
  | 'ready'
  | 'missing_file'
  | 'error';

export type CompressionPresetId =
  | 'ultra_small'
  | 'small'
  | 'balanced'
  | 'high_quality';

export interface CompressionPreset {
  id: CompressionPresetId;
  code: 'A' | 'B' | 'C' | 'D';
  name: string;
  label: string;
  maxHeight: number;
  crf: number;
  audioBitrateKbps: number;
  description: string;
  recommendedFor: string;
}

export interface StoredFileRef {
  key: string;
  bucket: StorageBucket;
  backend: StorageBackend;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

export interface VideoRecord {
  id: string;
  title: string;
  description: string;
  facebookUrl: string;
  facebookLinkType:
    | 'group'
    | 'watch'
    | 'share_video'
    | 'reel'
    | 'permalink'
    | 'fb_watch'
    | 'none';
  isPrivateGroupLink: boolean;
  groupName: string;
  categoryId: string;
  folderId: string | null;
  status: VideoStatus;
  originalFileRef: StoredFileRef | null;
  compressedFileRef: StoredFileRef | null;
  thumbnailRef: StoredFileRef | null;
  activeVersion: 'original' | 'compressed';
  originalSize: number;
  compressedSize: number;
  duration: number; // seconds
  width: number;
  height: number;
  mimeType: string;
  fileFingerprint: string; // fast SHA-256 fingerprint for duplicate detection
  isFavorite: boolean;
  importDate: number;
  updatedAt: number;
  lastWatchedAt: number | null;
  lastPosition: number; // seconds
  compressionPresetUsed: CompressionPresetId | null;
}

export interface CategoryRecord {
  id: string;
  name: string;
  color: string;
  isDefault: boolean;
  createdAt: number;
}

export interface FolderRecord {
  id: string;
  name: string;
  categoryId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface TagRecord {
  id: string;
  name: string;
  createdAt: number;
}

export interface VideoTagRecord {
  id: string;
  videoId: string;
  tagId: string;
}

export interface WatchHistoryRecord {
  id: string;
  videoId: string;
  positionSeconds: number;
  durationSeconds: number;
  watchedAt: number;
}

export type CompressionJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface CompressionJobRecord {
  id: string;
  videoId: string;
  videoTitle: string;
  presetId: CompressionPresetId;
  status: CompressionJobStatus;
  progress: number; // 0-100
  inputSize: number;
  outputSize: number;
  errorMessage: string | null;
  warningMessage: string | null;
  createdAt: number;
  updatedAt: number;
  startedAt: number | null;
  completedAt: number | null;
}

export type ImportJobStatus =
  | 'queued'
  | 'importing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface ImportQueueRecord {
  id: string;
  targetVideoId: string | null;
  fileName: string;
  fileSize: number;
  mimeType: string;
  status: ImportJobStatus;
  progress: number;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SettingRecord {
  key: string;
  value: string;
  updatedAt: number;
}

export interface FileBlobRecord {
  key: string;
  bucket: StorageBucket;
  data: ArrayBuffer;
  blob?: Blob;
  size: number;
  mimeType: string;
  updatedAt: number;
}

export interface StorageCapabilities {
  activeBackend: StorageBackend;
  opfsSupported: boolean;
  opfsWritable: boolean;
  indexedDbSupported: boolean;
  storageEstimateSupported: boolean;
  storagePersistSupported: boolean;
  isPersisted: boolean;
  wasmSupported: boolean;
  workerSupported: boolean;
  sharedArrayBufferSupported: boolean;
  pictureInPictureSupported: boolean;
  deviceMemoryGb: number | null;
  hardwareConcurrency: number | null;
  platformHint: 'ios' | 'android' | 'desktop';
  isStandalonePwa: boolean;
  fallbackReason: string | null;
}

export interface StorageQuotaInfo {
  usageBytes: number;
  quotaBytes: number;
  availableBytes: number;
  percentUsed: number;
  level: 'healthy' | 'warning' | 'critical';
  supported: boolean;
  isPersisted: boolean;
  breakdown: {
    originalsBytes: number;
    compressedBytes: number;
    thumbnailsBytes: number;
    tempBytes: number;
    fileCount: number;
  };
}

export interface IntegrityIssue {
  videoId: string;
  title: string;
  field: 'originalFileRef' | 'compressedFileRef' | 'thumbnailRef';
  key: string;
  reason: string;
}

export interface IntegrityReport {
  checkedAt: number;
  totalVideos: number;
  healthyVideos: number;
  missingFiles: IntegrityIssue[];
  orphanedKeys: string[];
  tempFilesCount: number;
  tempFilesBytes: number;
}

export interface BackupMetadataPayload {
  schemaVersion: number;
  app: 'facebook-video-learning-hub';
  exportedAt: string;
  notice: string;
  categories: CategoryRecord[];
  folders: FolderRecord[];
  tags: TagRecord[];
  videoTags: VideoTagRecord[];
  videos: VideoRecord[];
  watchHistory: WatchHistoryRecord[];
  settings: SettingRecord[];
}

export type AppTab = 'home' | 'import' | 'library' | 'compress' | 'settings';
