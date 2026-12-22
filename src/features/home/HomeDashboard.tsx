import React, { useMemo } from 'react';
import {
  AlertTriangle,
  Clock,
  Cpu,
  FileVideo,
  HardDrive,
  Link2,
  Play,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import { VideoThumbnail } from '../../components/VideoThumbnail';
import type {
  CategoryRecord,
  CompressionJobRecord,
  StorageCapabilities,
  StorageQuotaInfo,
  VideoRecord,
} from '../../types/models';
import {
  formatBytes,
  formatDuration,
  formatRelativeDate,
  formatTotalDuration,
} from '../../utils/format';

interface HomeDashboardProps {
  videos: VideoRecord[];
  categories: CategoryRecord[];
  jobs: CompressionJobRecord[];
  quota: StorageQuotaInfo | null;
  capabilities: StorageCapabilities | null;
  isOnline: boolean;
  onPlayVideo: (video: VideoRecord) => void;
  onGoSaveLink: () => void;
  onGoImportFile: () => void;
  onGoCompress: () => void;
  onGoSettings: () => void;
  onGoLibrary: () => void;
}

export const HomeDashboard: React.FC<HomeDashboardProps> = ({
  videos,
  categories,
  jobs,
  quota,
  capabilities,
  isOnline,
  onPlayVideo,
  onGoSaveLink,
  onGoImportFile,
  onGoCompress,
  onGoSettings,
  onGoLibrary,
}) => {
  const stats = useMemo(() => {
    const readyVideos = videos.filter((v) => v.status === 'ready');
    const pendingLinks = videos.filter((v) => v.status === 'link_only').length;
    const totalDuration = readyVideos.reduce((acc, v) => acc + (v.duration || 0), 0);
    const originalStorage = videos.reduce((acc, v) => acc + (v.originalSize || 0), 0);
    const compressedStorage = videos.reduce((acc, v) => acc + (v.compressedSize || 0), 0);

    // Space saved across videos that have both original & compressed sizes
    let spaceSaved = 0;
    for (const v of videos) {
      if (v.originalSize > 0 && v.compressedSize > 0 && v.originalSize > v.compressedSize) {
        spaceSaved += v.originalSize - v.compressedSize;
      }
    }
    // Also sum savings from completed compression jobs where original may later have been removed
    if (spaceSaved === 0) {
      for (const j of jobs) {
        if (j.status === 'completed' && j.inputSize > j.outputSize) {
          spaceSaved += j.inputSize - j.outputSize;
        }
      }
    }

    const failedOrInterruptedJobs = jobs.filter(
      (j) => j.status === 'failed' || j.status === 'interrupted'
    ).length;

    return {
      totalVideos: videos.length,
      readyCount: readyVideos.length,
      pendingLinks,
      totalDuration,
      originalStorage,
      compressedStorage,
      totalAppStorage: originalStorage + compressedStorage,
      spaceSaved,
      failedOrInterruptedJobs,
    };
  }, [videos, jobs]);

  const recentlyWatched = useMemo(
    () =>
      videos
        .filter((v) => v.status === 'ready' && v.lastWatchedAt !== null)
        .sort((a, b) => (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0))
        .slice(0, 4),
    [videos]
  );

  const recentlyAdded = useMemo(
    () => [...videos].sort((a, b) => b.importDate - a.importDate).slice(0, 5),
    [videos]
  );

  const categoryMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories]
  );

  return (
    <div className="space-y-4">
      {/* Compact Hero / Quick Actions */}
      <section className="surface-card space-y-3.5 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-white">
              Facebook Video Learning Hub
            </h1>
            <p className="mt-0.5 text-xs text-[#9aa4b6]">
              Local-only study vault ·{' '}
              {capabilities?.activeBackend === 'opfs' ? 'OPFS Active' : 'IndexedDB Storage'} · No
              cloud uploads
            </p>
          </div>
          {!isOnline && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
              <WifiOff className="h-3 w-3" />
              Offline
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button type="button" onClick={onGoSaveLink} className="btn-primary text-xs sm:text-sm">
            <Link2 className="h-4 w-4" />
            <span>Save FB Link</span>
          </button>
          <button
            type="button"
            onClick={onGoImportFile}
            className="btn-secondary text-xs sm:text-sm"
          >
            <FileVideo className="h-4 w-4 text-blue-400" />
            <span>Import Video</span>
          </button>
        </div>
      </section>

      {/* Low Storage or Failed Job Warnings */}
      {quota && (quota.level === 'warning' || quota.level === 'critical') && (
        <div
          className={`flex items-start justify-between gap-3 rounded-2xl border p-3.5 text-xs ${
            quota.level === 'critical'
              ? 'border-red-500/35 bg-red-500/10 text-red-200'
              : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">
                {quota.level === 'critical'
                  ? 'Local device storage is critically low'
                  : 'Local browser storage is filling up'}
              </p>
              <p className="mt-0.5 opacity-85">
                {formatBytes(quota.availableBytes)} estimated free. Compress videos or export
                backups in Settings.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onGoSettings}
            className="shrink-0 rounded-lg bg-white/10 px-2.5 py-1 font-semibold text-white"
          >
            Manage
          </button>
        </div>
      )}

      {stats.failedOrInterruptedJobs > 0 && (
        <button
          type="button"
          onClick={onGoCompress}
          className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-left text-xs text-amber-200"
        >
          <div className="flex items-center gap-2.5">
            <Cpu className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              <strong>{stats.failedOrInterruptedJobs}</strong> failed or interrupted compression job
              {stats.failedOrInterruptedJobs === 1 ? '' : 's'} — tap to review or restart
            </span>
          </div>
          <span className="font-semibold text-amber-300">Open →</span>
        </button>
      )}

      {/* Primary KPI Grid */}
      <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
        <div className="surface-card p-3.5">
          <p className="text-[11px] font-medium text-[#8a94a8]">Total Videos</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-white">{stats.totalVideos}</p>
          <p className="mt-0.5 text-[11px] text-[#6c778c]">
            {stats.readyCount} offline · {stats.pendingLinks} pending
          </p>
        </div>

        <div className="surface-card p-3.5">
          <p className="text-[11px] font-medium text-[#8a94a8]">Total Duration</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-white">
            {formatTotalDuration(stats.totalDuration)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#6c778c]">Ready for offline study</p>
        </div>

        <div className="surface-card p-3.5">
          <p className="text-[11px] font-medium text-[#8a94a8]">Space Saved</p>
          <p className="mt-1 text-2xl font-bold tracking-tight text-emerald-400">
            {formatBytes(stats.spaceSaved)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#6c778c]">Via local FFmpeg.wasm</p>
        </div>

        <div className="surface-card p-3.5">
          <p className="text-[11px] font-medium text-[#8a94a8]">Original Storage</p>
          <p className="mt-1 text-lg font-bold text-white">{formatBytes(stats.originalStorage)}</p>
          <p className="mt-0.5 text-[11px] text-[#6c778c]">Protected originals</p>
        </div>

        <div className="surface-card p-3.5">
          <p className="text-[11px] font-medium text-[#8a94a8]">Compressed Storage</p>
          <p className="mt-1 text-lg font-bold text-blue-400">
            {formatBytes(stats.compressedStorage)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#6c778c]">H.264 / AAC MP4</p>
        </div>

        <div className="surface-card p-3.5">
          <p className="text-[11px] font-medium text-[#8a94a8]">Pending / Failed</p>
          <p className="mt-1 text-lg font-bold text-white">
            {stats.pendingLinks}{' '}
            <span className="text-xs font-normal text-[#6c778c]">/</span>{' '}
            <span
              className={
                stats.failedOrInterruptedJobs > 0 ? 'text-amber-400' : 'text-[#9aa4b6]'
              }
            >
              {stats.failedOrInterruptedJobs}
            </span>
          </p>
          <p className="mt-0.5 text-[11px] text-[#6c778c]">Waiting links / Jobs</p>
        </div>
      </section>

      {/* Storage Utilization Bar */}
      <section className="surface-card space-y-2.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <HardDrive className="h-4 w-4 text-blue-400" />
            <span>Local Storage Usage</span>
          </div>
          <button
            type="button"
            onClick={onGoSettings}
            className="text-xs font-medium text-blue-400 hover:underline"
          >
            Storage &amp; Backup →
          </button>
        </div>

        <div className="h-2.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className={`h-full rounded-full ${
              quota?.level === 'critical'
                ? 'bg-red-500'
                : quota?.level === 'warning'
                  ? 'bg-amber-500'
                  : 'bg-blue-500'
            }`}
            style={{
              width: `${Math.max(quota && quota.usageBytes > 0 ? 3 : 0, quota?.percentUsed ?? 0)}%`,
            }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9aa4b6]">
          <span>
            Used: <strong className="text-white">{formatBytes(quota?.usageBytes ?? stats.totalAppStorage)}</strong>
            {quota?.supported && ` of ${formatBytes(quota.quotaBytes)} (${quota.percentUsed}%)`}
          </span>
          <span>
            {quota?.isPersisted ? 'Persistent storage granted' : 'Standard browser storage'}
          </span>
        </div>
      </section>

      {/* Recently Watched */}
      <section className="surface-card space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Clock className="h-4 w-4 text-blue-400" />
            <span>Recently Watched</span>
          </h2>
          {recentlyWatched.length > 0 && (
            <button type="button" onClick={onGoLibrary} className="text-xs text-blue-400">
              View all
            </button>
          )}
        </div>

        {recentlyWatched.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-[#6c778c]">
            Videos you watch appear here with automatic playback resume — even when offline.
          </p>
        ) : (
          <div className="space-y-2.5">
            {recentlyWatched.map((v) => {
              const pct =
                v.duration > 0 ? Math.min(100, Math.round((v.lastPosition / v.duration) * 100)) : 0;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => onPlayVideo(v)}
                  className="surface-elevated flex w-full cursor-pointer items-center gap-3 p-2.5 text-left hover:border-blue-500/40"
                >
                  <VideoThumbnail
                    thumbnailRef={v.thumbnailRef}
                    status={v.status}
                    title={v.title}
                    durationLabel={v.duration > 0 ? formatDuration(v.duration) : undefined}
                    className="h-14 w-24 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-white">{v.title}</p>
                    <p className="mt-0.5 text-[11px] text-[#9aa4b6]">
                      Resume at {formatDuration(v.lastPosition)} ·{' '}
                      {formatRelativeDate(v.lastWatchedAt)}
                    </p>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div className="h-full rounded-full bg-blue-500" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600/20 text-blue-400">
                    <Play className="ml-0.5 h-4 w-4" />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Recently Added */}
      <section className="surface-card space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
            <Sparkles className="h-4 w-4 text-blue-400" />
            <span>Recently Added</span>
          </h2>
          {recentlyAdded.length > 0 && (
            <button type="button" onClick={onGoLibrary} className="text-xs text-blue-400">
              Open Library
            </button>
          )}
        </div>

        {recentlyAdded.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 p-5 text-center">
            <p className="text-sm font-medium text-[#cfd6e4]">Your local learning hub is empty</p>
            <p className="mt-1 text-xs text-[#6c778c]">
              Start by saving a Private Facebook Group video link or importing an MP4/MOV video from
              your phone.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {recentlyAdded.map((v) => (
              <div
                key={v.id}
                className="surface-elevated flex items-center justify-between gap-3 p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-white">{v.title}</p>
                  <p className="mt-0.5 text-[11px] text-[#9aa4b6]">
                    {categoryMap.get(v.categoryId) ?? 'Other'} ·{' '}
                    {v.status === 'ready'
                      ? formatBytes(v.compressedSize || v.originalSize)
                      : 'Waiting for Video File'}{' '}
                    · {formatRelativeDate(v.importDate)}
                  </p>
                </div>
                {v.status === 'ready' ? (
                  <button
                    type="button"
                    onClick={() => onPlayVideo(v)}
                    className="btn-secondary min-h-[36px] shrink-0 px-3 py-1 text-xs"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Play</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onGoImportFile}
                    className="btn-primary min-h-[36px] shrink-0 px-3 py-1 text-xs"
                  >
                    <span>Attach File</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
