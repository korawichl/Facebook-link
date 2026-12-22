import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Cpu,
  Download,
  ExternalLink,
  Maximize,
  Pause,
  Pencil,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db, recordWatchProgress } from '../../db/database';
import {
  deleteCompressedKeepOriginal,
  deleteOriginalKeepCompressed,
} from '../../services/videoService';
import { storageManager } from '../../storage/storageManager';
import type { CategoryRecord, TagRecord, VideoRecord } from '../../types/models';
import {
  calcSavingsPercent,
  formatBytes,
  formatDuration,
  formatResolution,
} from '../../utils/format';

const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

interface VideoPlayerModalProps {
  video: VideoRecord;
  category?: CategoryRecord;
  tags: TagRecord[];
  isOnline: boolean;
  onClose: () => void;
  onEdit: (video: VideoRecord) => void;
  onCompress: (video: VideoRecord) => void;
  onRefresh: () => Promise<void>;
}

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  video,
  category,
  tags,
  isOnline,
  onClose,
  onEdit,
  onCompress,
  onRefresh,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastSavedPosRef = useRef<number>(video.lastPosition || 0);

  const [version, setVersion] = useState<'original' | 'compressed'>(
    video.activeVersion === 'compressed' && video.compressedFileRef
      ? 'compressed'
      : video.originalFileRef
        ? 'original'
        : 'compressed'
  );
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(video.lastPosition || 0);
  const [duration, setDuration] = useState(video.duration || 0);
  const [speed, setSpeed] = useState<number>(1);
  const [volume, setVolume] = useState<number>(1);
  const [muted, setMuted] = useState(false);
  const [resumeRestored, setResumeRestored] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const pipSupported =
    typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled);

  const activeRef =
    version === 'compressed'
      ? video.compressedFileRef ?? video.originalFileRef
      : video.originalFileRef ?? video.compressedFileRef;

  // Load local Object URL from OPFS / IndexedDB Blob fallback
  useEffect(() => {
    let mounted = true;
    let objectUrl: string | null = null;
    setLoadError(null);
    setResumeRestored(false);

    if (!activeRef) {
      setVideoUrl(null);
      setLoadError('No local video file is stored for this entry yet.');
      return;
    }

    storageManager
      .createObjectUrl(activeRef)
      .then((url) => {
        if (!mounted) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        if (!url) {
          setLoadError(
            'The local video file is missing from browser storage. Run an Integrity Check in Settings or re-import the video.'
          );
          return;
        }
        objectUrl = url;
        setVideoUrl(url);
      })
      .catch((err) => {
        if (mounted) {
          setLoadError(err instanceof Error ? err.message : 'Unable to load local video file.');
        }
      });

    return () => {
      mounted = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [activeRef]);

  // Persist watch position cleanly on unmount
  useEffect(() => {
    return () => {
      const el = videoRef.current;
      if (el && Number.isFinite(el.currentTime) && el.currentTime > 0) {
        void recordWatchProgress(video.id, el.currentTime, el.duration || video.duration);
      }
    };
  }, [video.id, video.duration]);

  const handleLoadedMetadata = () => {
    const el = videoRef.current;
    if (!el) return;
    const realDur = Number.isFinite(el.duration) ? el.duration : video.duration;
    setDuration(realDur);
    el.playbackRate = speed;
    el.volume = volume;
    el.muted = muted;

    if (!resumeRestored && video.lastPosition > 2 && video.lastPosition < realDur - 3) {
      try {
        el.currentTime = video.lastPosition;
        setCurrentTime(video.lastPosition);
      } catch {
        // ignore seek error on partial metadata
      }
      setResumeRestored(true);
    }

    // Backfill duration/resolution if missing from initial import probe
    if ((video.duration === 0 && realDur > 0) || (video.width === 0 && el.videoWidth > 0)) {
      void db.videos.update(video.id, {
        duration: realDur || video.duration,
        width: el.videoWidth || video.width,
        height: el.videoHeight || video.height,
        updatedAt: Date.now(),
      });
    }
  };

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    setCurrentTime(el.currentTime);
    // Save progress locally every 4 seconds of playback delta
    if (Math.abs(el.currentTime - lastSavedPosRef.current) >= 4) {
      lastSavedPosRef.current = el.currentTime;
      void recordWatchProgress(video.id, el.currentTime, el.duration || duration);
    }
  };

  const togglePlay = async () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      try {
        await el.play();
      } catch {
        setLoadError('Playback could not start. Tap the video or check codec compatibility.');
      }
    } else {
      el.pause();
      void recordWatchProgress(video.id, el.currentTime, el.duration || duration);
    }
  };

  const handleSeek = (nextSec: number) => {
    const el = videoRef.current;
    if (!el) return;
    const clamped = Math.max(0, Math.min(duration || 0, nextSec));
    el.currentTime = clamped;
    setCurrentTime(clamped);
    lastSavedPosRef.current = clamped;
    void recordWatchProgress(video.id, clamped, duration);
  };

  const handleSpeedChange = (nextSpeed: number) => {
    setSpeed(nextSpeed);
    if (videoRef.current) {
      videoRef.current.playbackRate = nextSpeed;
    }
  };

  const handleVolumeChange = (nextVol: number) => {
    setVolume(nextVol);
    setMuted(nextVol === 0);
    if (videoRef.current) {
      videoRef.current.volume = nextVol;
      videoRef.current.muted = nextVol === 0;
    }
  };

  const toggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  };

  const handleFullscreen = async () => {
    const el = videoRef.current as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (!el) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (containerRef.current?.requestFullscreen) {
      await containerRef.current.requestFullscreen();
    } else if (el.webkitEnterFullscreen) {
      // iOS Safari native fullscreen video
      el.webkitEnterFullscreen();
    }
  };

  const handlePiP = async () => {
    const el = videoRef.current;
    if (!el || !pipSupported) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await el.requestPictureInPicture();
      }
    } catch {
      setActionMessage('Picture-in-Picture is not active on this device right now.');
    }
  };

  const handleSwitchVersion = async (nextVersion: 'original' | 'compressed') => {
    const el = videoRef.current;
    if (el) {
      lastSavedPosRef.current = el.currentTime;
      await recordWatchProgress(video.id, el.currentTime, el.duration || duration);
    }
    setVersion(nextVersion);
    await db.videos.update(video.id, { activeVersion: nextVersion, updatedAt: Date.now() });
    await onRefresh();
  };

  const handleExport = async () => {
    try {
      await storageManager.exportSingleVideo(video, version);
      setActionMessage('Video export started via browser download.');
    } catch (err) {
      setActionMessage(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleRemoveOriginal = async () => {
    const ok = window.confirm(
      `Remove the larger original file (${formatBytes(video.originalSize)}) and keep the compressed version (${formatBytes(video.compressedSize)})? This frees space permanently.`
    );
    if (!ok) return;
    await deleteOriginalKeepCompressed(video.id);
    setVersion('compressed');
    await onRefresh();
    setActionMessage('Original file deleted. Compressed version is now the sole local copy.');
  };

  const handleRemoveCompressed = async () => {
    const ok = window.confirm(
      `Remove the compressed copy (${formatBytes(video.compressedSize)}) and keep the original?`
    );
    if (!ok) return;
    await deleteCompressedKeepOriginal(video.id);
    setVersion('original');
    await onRefresh();
    setActionMessage('Compressed copy deleted.');
  };

  const savingsPct = calcSavingsPercent(video.originalSize, video.compressedSize);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-[#0b0d12]/95 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Video Player: ${video.title}`}
    >
      {/* Top Bar */}
      <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-white/8 bg-[#111318]/95 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold text-white">{video.title}</h2>
          <p className="truncate text-[11px] text-[#9aa4b6]">
            {category?.name ?? 'Other'}
            {video.groupName ? ` · ${video.groupName}` : ''} · Plays 100% offline
          </p>
        </div>
        <button
          type="button"
          onClick={async () => {
            if (videoRef.current) {
              await recordWatchProgress(
                video.id,
                videoRef.current.currentTime,
                videoRef.current.duration || duration
              );
            }
            await onRefresh();
            onClose();
          }}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/8 text-white hover:bg-white/15"
          aria-label="Close video player"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="mx-auto w-full max-w-3xl flex-1 space-y-4 p-4">
        {/* Player Container */}
        <div
          ref={containerRef}
          className="overflow-hidden rounded-2xl border border-white/10 bg-black"
        >
          {loadError ? (
            <div className="flex aspect-video flex-col items-center justify-center p-6 text-center">
              <AlertCircle className="h-8 w-8 text-amber-400" />
              <p className="mt-2 max-w-md text-sm text-[#cfd6e4]">{loadError}</p>
            </div>
          ) : (
            <div className="relative aspect-video bg-black">
              <video
                ref={videoRef}
                src={videoUrl ?? undefined}
                playsInline
                preload="metadata"
                onClick={togglePlay}
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onEnded={() => {
                  setIsPlaying(false);
                  void recordWatchProgress(video.id, duration, duration);
                }}
                onError={() =>
                  setLoadError(
                    'This browser cannot decode the video codec natively. Try compressing to MP4 (H.264 / AAC) in the Compress tab.'
                  )
                }
                className="h-full w-full cursor-pointer object-contain"
              />
            </div>
          )}

          {/* Custom Mobile-Friendly Controls */}
          <div className="space-y-3 bg-[#141720] p-3.5">
            {/* Seek Bar */}
            <div className="flex items-center gap-3">
              <span className="w-11 text-right font-mono text-[11px] text-[#9aa4b6]">
                {formatDuration(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(1, duration)}
                step={0.5}
                value={Math.min(currentTime, Math.max(1, duration))}
                onChange={(e) => handleSeek(Number(e.target.value))}
                aria-label="Seek video position"
                className="h-2 flex-1 cursor-pointer accent-blue-500"
              />
              <span className="w-11 font-mono text-[11px] text-[#9aa4b6]">
                {formatDuration(duration)}
              </span>
            </div>

            {/* Primary Controls Row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSeek(currentTime - 10)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-white hover:bg-white/12"
                  aria-label="Rewind 10 seconds"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={togglePlay}
                  disabled={!videoUrl}
                  className="flex h-11 w-12 items-center justify-center rounded-xl bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40"
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
                </button>
                <button
                  type="button"
                  onClick={() => handleSeek(currentTime + 10)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-white hover:bg-white/12"
                  aria-label="Forward 10 seconds"
                >
                  <RotateCw className="h-4 w-4" />
                </button>
              </div>

              {/* Volume & Utilities */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={toggleMute}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-white hover:bg-white/12"
                  aria-label={muted ? 'Unmute' : 'Mute'}
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" />
                  ) : (
                    <Volume2 className="h-4 w-4" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  aria-label="Volume"
                  className="hidden w-20 accent-blue-500 sm:block"
                />
                {pipSupported && (
                  <button
                    type="button"
                    onClick={handlePiP}
                    className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-white hover:bg-white/12"
                    aria-label="Picture in Picture"
                  >
                    <PictureInPicture2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleFullscreen}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/6 text-white hover:bg-white/12"
                  aria-label="Toggle Fullscreen"
                >
                  <Maximize className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Playback Speed Strip (0.5x – 2.0x) */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] font-medium text-[#6c778c]">Speed:</span>
              {PLAYBACK_SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => handleSpeedChange(s)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    speed === s
                      ? 'bg-blue-600 text-white'
                      : 'bg-white/6 text-[#9aa4b6] hover:text-white'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Version Switcher when both Original and Compressed exist */}
        {video.originalFileRef && video.compressedFileRef && (
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-3.5">
            <div>
              <p className="text-xs font-semibold text-white">Local Playback Copy</p>
              <p className="text-[11px] text-[#9aa4b6]">
                Original {formatBytes(video.originalSize)} · Compressed{' '}
                {formatBytes(video.compressedSize)}
                {savingsPct > 0 ? ` (${savingsPct}% smaller)` : ''}
              </p>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => handleSwitchVersion('compressed')}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold ${
                  version === 'compressed'
                    ? 'bg-blue-600 text-white'
                    : 'bg-white/6 text-[#9aa4b6]'
                }`}
              >
                Compressed
              </button>
              <button
                type="button"
                onClick={() => handleSwitchVersion('original')}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold ${
                  version === 'original'
                    ? 'bg-blue-600 text-white'
                    : 'bg-white/6 text-[#9aa4b6]'
                }`}
              >
                Original
              </button>
            </div>
          </div>
        )}

        {actionMessage && (
          <div className="rounded-xl border border-blue-500/25 bg-blue-500/10 px-3.5 py-2.5 text-xs text-blue-200">
            {actionMessage}
          </div>
        )}

        {/* Metadata & Quick Actions */}
        <div className="surface-card space-y-3 p-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(video);
              }}
              className="btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Edit Metadata</span>
            </button>

            {video.originalFileRef && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onCompress(video);
                }}
                className="btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
              >
                <Cpu className="h-3.5 w-3.5" />
                <span>Compress</span>
              </button>
            )}

            {(video.originalFileRef || video.compressedFileRef) && (
              <button
                type="button"
                onClick={handleExport}
                className="btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export Video</span>
              </button>
            )}

            {video.facebookUrl &&
              (isOnline ? (
                <a
                  href={video.facebookUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open on Facebook</span>
                </a>
              ) : (
                <span className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/8 px-3 text-xs text-[#6c778c]">
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Offline (FB link unavailable)</span>
                </span>
              ))}
          </div>

          {video.description && (
            <p className="text-xs leading-relaxed text-[#cfd6e4]">{video.description}</p>
          )}

          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <span
                  key={t.id}
                  className="rounded-md bg-blue-500/12 px-2 py-0.5 text-[11px] font-medium text-blue-300"
                >
                  #{t.name}
                </span>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 border-t border-white/8 pt-3 text-xs text-[#9aa4b6] sm:grid-cols-4">
            <div>
              <span className="block text-[10px] text-[#6c778c]">Resolution</span>
              <span className="font-medium text-white">
                {formatResolution(video.width, video.height)}
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-[#6c778c]">Original Size</span>
              <span className="font-medium text-white">
                {video.originalSize > 0 ? formatBytes(video.originalSize) : 'None'}
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-[#6c778c]">Compressed Size</span>
              <span className="font-medium text-white">
                {video.compressedSize > 0 ? formatBytes(video.compressedSize) : 'Not compressed'}
              </span>
            </div>
            <div>
              <span className="block text-[10px] text-[#6c778c]">Storage Layer</span>
              <span className="font-medium text-white">
                {activeRef?.backend === 'opfs' ? 'OPFS' : 'IndexedDB'}
              </span>
            </div>
          </div>

          {/* Optional manual space reclamation when both versions exist */}
          {video.originalFileRef && video.compressedFileRef && (
            <div className="flex flex-wrap gap-2 border-t border-white/8 pt-3">
              <button
                type="button"
                onClick={handleRemoveOriginal}
                className="btn-danger min-h-[38px] px-3 py-1.5 text-xs"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete Original to Free {formatBytes(video.originalSize)}</span>
              </button>
              <button
                type="button"
                onClick={handleRemoveCompressed}
                className="btn-secondary min-h-[38px] px-3 py-1.5 text-xs"
              >
                <span>Delete Compressed Copy</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
