import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Play,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Trash2,
  XCircle,
} from 'lucide-react';
import { db } from '../../db/database';
import {
  COMPRESSION_PRESETS,
  compressionEngine,
  evaluateCompressionSafety,
  getPresetById,
} from '../../services/compressionEngine';
import type {
  CompressionJobRecord,
  CompressionPresetId,
  StorageCapabilities,
  StorageQuotaInfo,
  VideoRecord,
} from '../../types/models';
import {
  calcSavingsPercent,
  formatBytes,
  formatDuration,
  formatRelativeDate,
  formatResolution,
} from '../../utils/format';

interface CompressViewProps {
  videos: VideoRecord[];
  jobs: CompressionJobRecord[];
  capabilities: StorageCapabilities | null;
  quota: StorageQuotaInfo | null;
  preselectedVideoId: string | null;
  onClearPreselectedVideo: () => void;
  onRefresh: () => Promise<void>;
  onPlayVideo: (video: VideoRecord) => void;
}

export const CompressView: React.FC<CompressViewProps> = ({
  videos,
  jobs,
  capabilities,
  quota,
  preselectedVideoId,
  onClearPreselectedVideo,
  onRefresh,
  onPlayVideo,
}) => {
  const compressibleVideos = useMemo(
    () => videos.filter((v) => v.status === 'ready' && Boolean(v.originalFileRef)),
    [videos]
  );

  const [selectedVideoId, setSelectedVideoId] = useState<string>(
    preselectedVideoId ?? compressibleVideos[0]?.id ?? ''
  );
  const [presetId, setPresetId] = useState<CompressionPresetId>('balanced');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stageText, setStageText] = useState('');
  const [recentLogs, setRecentLogs] = useState<string[]>([]);
  const [showLogs, setShowLogs] = useState(false);
  const [resultBanner, setResultBanner] = useState<{
    type: 'success' | 'error' | 'warning';
    text: string;
  } | null>(null);

  React.useEffect(() => {
    if (preselectedVideoId) {
      setSelectedVideoId(preselectedVideoId);
      onClearPreselectedVideo();
    } else if (!selectedVideoId && compressibleVideos.length > 0) {
      setSelectedVideoId(compressibleVideos[0].id);
    }
  }, [preselectedVideoId, compressibleVideos, selectedVideoId, onClearPreselectedVideo]);

  const selectedVideo = useMemo(
    () => compressibleVideos.find((v) => v.id === selectedVideoId) ?? null,
    [compressibleVideos, selectedVideoId]
  );

  const selectedPreset = useMemo(() => getPresetById(presetId), [presetId]);

  const safety = useMemo(() => {
    if (!selectedVideo || !capabilities || !quota) return null;
    return evaluateCompressionSafety(selectedVideo, selectedPreset, capabilities, quota);
  }, [selectedVideo, selectedPreset, capabilities, quota]);

  const sortedJobs = useMemo(
    () => [...jobs].sort((a, b) => b.updatedAt - a.updatedAt),
    [jobs]
  );

  const interruptedJobs = useMemo(
    () => sortedJobs.filter((j) => j.status === 'interrupted'),
    [sortedJobs]
  );

  const runCompression = async (
    targetVideo: VideoRecord,
    targetPreset: CompressionPresetId,
    retryJobId?: string
  ) => {
    setResultBanner(null);
    setRunning(true);
    setProgress(2);
    setStageText('Preparing local FFmpeg.wasm Web Worker...');
    setRecentLogs([]);

    try {
      const completed = await compressionEngine.compressVideo(
        targetVideo,
        targetPreset,
        {
          onProgress: (pct, stage) => {
            setProgress(pct);
            setStageText(stage);
          },
          onLog: (line) => {
            setRecentLogs((prev) => [...prev.slice(-24), line]);
          },
        },
        retryJobId
      );

      const savedPct = calcSavingsPercent(completed.inputSize, completed.outputSize);
      if (completed.warningMessage) {
        setResultBanner({ type: 'warning', text: completed.warningMessage });
      } else {
        setResultBanner({
          type: 'success',
          text: `Compressed "${targetVideo.title}": ${formatBytes(completed.inputSize)} -> ${formatBytes(completed.outputSize)} (${savedPct}% smaller). Original file preserved safely.`,
        });
      }
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      setResultBanner({
        type: isAbort ? 'warning' : 'error',
        text: isAbort
          ? 'Compression cancelled. Your original video file was not changed.'
          : err instanceof Error
            ? err.message
            : 'Compression failed.',
      });
    } finally {
      setRunning(false);
      await onRefresh();
    }
  };

  const handleCancel = async () => {
    setStageText('Stopping FFmpeg worker...');
    await compressionEngine.cancelActiveJob();
    setRunning(false);
    await onRefresh();
  };

  const handleRestartJob = async (job: CompressionJobRecord) => {
    const video = videos.find((v) => v.id === job.videoId);
    if (!video || !video.originalFileRef) {
      setResultBanner({
        type: 'error',
        text: 'Original video for this job is no longer available.',
      });
      return;
    }
    setSelectedVideoId(video.id);
    setPresetId(job.presetId);
    await runCompression(video, job.presetId, job.id);
  };

  const handleClearFinishedJobs = async () => {
    const removable = jobs.filter((j) => j.status !== 'running');
    await db.compressionJobs.bulkDelete(removable.map((j) => j.id));
    await onRefresh();
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-white">Local Compression Engine</h1>
        <p className="text-xs text-[#9aa4b6]">
          100% on-device FFmpeg.wasm H.264 / AAC compression · Original files are never deleted automatically
        </p>
      </div>

      {/* Interrupted Jobs Recovery Banner */}
      {interruptedJobs.length > 0 && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-amber-200">
                {interruptedJobs.length} Compression Job
                {interruptedJobs.length === 1 ? '' : 's'} Interrupted
              </h2>
              <p className="mt-1 text-xs text-amber-200/80">
                The browser closed or suspended while encoding. Original video files are intact.
                Tap Restart below to run locally again.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Video Picker & Preset Selector */}
      <div className="surface-card space-y-4 p-4">
        <div>
          <label htmlFor="comp-video-select" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
            Select Local Video to Compress
          </label>
          {compressibleVideos.length === 0 ? (
            <div className="rounded-xl border border-dashed border-white/10 p-5 text-center text-xs text-[#9aa4b6]">
              No local video files imported yet. Go to the <strong className="text-white">Import</strong> tab
              to import a video file first.
            </div>
          ) : (
            <select
              id="comp-video-select"
              value={selectedVideoId}
              onChange={(e) => setSelectedVideoId(e.target.value)}
              disabled={running}
              className="input-field"
            >
              {compressibleVideos.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title} ({formatBytes(v.originalSize)}
                  {v.compressedSize > 0 ? ` · Compressed: ${formatBytes(v.compressedSize)}` : ''})
                </option>
              ))}
            </select>
          )}
        </div>

        {selectedVideo && (
          <div className="surface-elevated grid grid-cols-3 gap-2 p-3 text-center">
            <div>
              <p className="text-[11px] text-[#6c778c]">Original Size</p>
              <p className="mt-0.5 text-sm font-semibold text-white">
                {formatBytes(selectedVideo.originalSize)}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6c778c]">Resolution</p>
              <p className="mt-0.5 text-sm font-semibold text-white">
                {selectedVideo.width && selectedVideo.height
                  ? formatResolution(selectedVideo.width, selectedVideo.height).split(' ')[0]
                  : 'Unknown'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#6c778c]">Duration</p>
              <p className="mt-0.5 text-sm font-semibold text-white">
                {formatDuration(selectedVideo.duration)}
              </p>
            </div>
          </div>
        )}

        {/* 4 Presets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-medium text-[#9aa4b6]">
              <Sliders className="h-3.5 w-3.5" />
              <span>Compression Preset (MP4 · H.264 · AAC · No Upscaling)</span>
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {COMPRESSION_PRESETS.map((preset) => {
              const active = preset.id === presetId;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={running}
                  onClick={() => setPresetId(preset.id)}
                  className={`cursor-pointer rounded-2xl border p-3.5 text-left transition ${
                    active
                      ? 'border-blue-500 bg-blue-500/12'
                      : 'border-white/8 bg-[#1c202b] hover:border-white/15'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold tracking-wide text-blue-400">
                      PRESET {preset.code} · {preset.name}
                    </span>
                    <span className="rounded-md bg-white/8 px-2 py-0.5 text-[11px] font-medium text-white">
                      {preset.maxHeight}p
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs text-[#cfd6e4]">
                    CRF {preset.crf} · Audio {preset.audioBitrateKbps} kbps
                  </p>
                  <p className="mt-1 text-[11px] text-[#8d97aa]">{preset.recommendedFor}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Mobile Performance Safety Check */}
        {safety && (
          <div
            className={`rounded-2xl border p-3.5 text-xs ${
              safety.riskLevel === 'blocked'
                ? 'border-red-500/35 bg-red-500/10 text-red-200'
                : safety.riskLevel === 'high_risk'
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : safety.riskLevel === 'caution'
                    ? 'border-blue-500/25 bg-blue-500/8 text-blue-200'
                    : 'border-emerald-500/25 bg-emerald-500/8 text-emerald-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2 font-semibold">
              <span className="flex items-center gap-1.5">
                {safety.riskLevel === 'safe' ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                ) : (
                  <ShieldAlert className="h-4 w-4" />
                )}
                <span>
                  Mobile Safety Check:{' '}
                  {safety.riskLevel === 'blocked'
                    ? 'Cannot Proceed'
                    : safety.riskLevel === 'high_risk'
                      ? 'High Memory Risk'
                      : safety.riskLevel === 'caution'
                        ? 'Proceed with Caution'
                        : 'Ready for Local Encoding'}
                </span>
              </span>
              <span className="font-normal opacity-80">
                Temp est: ~{formatBytes(safety.estimatedTempBytes)}
              </span>
            </div>

            {safety.warnings.length > 0 && (
              <ul className="mt-2 space-y-1 opacity-90">
                {safety.warnings.map((w, idx) => (
                  <li key={idx}>• {w}</li>
                ))}
              </ul>
            )}

            {safety.recommendations.length > 0 && (
              <div className="mt-2 border-t border-white/10 pt-2 opacity-90">
                <span className="font-medium">Recommendation: </span>
                {safety.recommendations.join(' ')}
              </div>
            )}
          </div>
        )}

        {/* Active Progress Bar */}
        {running && (
          <div className="surface-elevated space-y-2.5 p-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-medium text-white">
                <Cpu className="h-4 w-4 text-blue-400" />
                <span>{stageText}</span>
              </span>
              <span className="font-semibold text-blue-400">{progress}%</span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-blue-500 transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setShowLogs((prev) => !prev)}
                className="text-[11px] text-[#9aa4b6] underline"
              >
                {showLogs ? 'Hide FFmpeg log' : 'Show FFmpeg log'}
              </button>
              <span className="text-[11px] text-[#9aa4b6]">
                Keep tab active on mobile
              </span>
            </div>
            {showLogs && recentLogs.length > 0 && (
              <pre className="max-h-36 overflow-y-auto rounded-xl bg-black/50 p-2.5 text-[10px] leading-relaxed text-[#9aa4b6]">
                {recentLogs.join('\n')}
              </pre>
            )}
          </div>
        )}

        {resultBanner && (
          <div
            role="status"
            className={`rounded-xl border px-3.5 py-2.5 text-xs ${
              resultBanner.type === 'error'
                ? 'border-red-500/30 bg-red-500/10 text-red-200'
                : resultBanner.type === 'warning'
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            {resultBanner.text}
          </div>
        )}

        {/* Action buttons */}
        <div className="flex gap-2">
          {running ? (
            <button type="button" onClick={handleCancel} className="btn-danger w-full">
              <XCircle className="h-4 w-4" />
              <span>Cancel Compression</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!selectedVideo || !safety?.canProceed}
              onClick={() => selectedVideo && runCompression(selectedVideo, presetId)}
              className="btn-primary w-full"
            >
              <Cpu className="h-4 w-4" />
              <span>
                Start Local Compression ({selectedPreset.maxHeight}p · {selectedPreset.name})
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Recoverable Compression Queue & History */}
      <div className="surface-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">
            Compression Queue &amp; History ({sortedJobs.length})
          </h2>
          {sortedJobs.some((j) => j.status !== 'running') && (
            <button
              type="button"
              onClick={handleClearFinishedJobs}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[#9aa4b6] hover:bg-white/5 hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear history</span>
            </button>
          )}
        </div>

        {sortedJobs.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/10 p-5 text-center text-xs text-[#6c778c]">
            No compression jobs yet. Compressed MP4s are stored alongside originals so you can verify
            quality before freeing space.
          </p>
        ) : (
          <div className="space-y-2.5">
            {sortedJobs.map((job) => {
              const preset = getPresetById(job.presetId);
              const savedPct = calcSavingsPercent(job.inputSize, job.outputSize);
              const videoRef = videos.find((v) => v.id === job.videoId);

              return (
                <div key={job.id} className="surface-elevated space-y-2 p-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-white">{job.videoTitle}</p>
                      <p className="mt-0.5 text-xs text-[#9aa4b6]">
                        {preset.label} · {formatRelativeDate(job.updatedAt)}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase ${
                        job.status === 'completed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : job.status === 'running'
                            ? 'bg-blue-500/15 text-blue-300'
                            : job.status === 'interrupted'
                              ? 'bg-amber-500/15 text-amber-300'
                              : job.status === 'cancelled'
                                ? 'bg-white/10 text-[#9aa4b6]'
                                : 'bg-red-500/15 text-red-300'
                      }`}
                    >
                      {job.status}
                    </span>
                  </div>

                  {job.status === 'completed' && (
                    <div className="flex flex-wrap items-center gap-3 text-xs text-[#cfd6e4]">
                      <span>Input: {formatBytes(job.inputSize)}</span>
                      <span>→</span>
                      <span className="font-semibold text-white">
                        Output: {formatBytes(job.outputSize)}
                      </span>
                      {savedPct > 0 && (
                        <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-semibold text-emerald-300">
                          -{savedPct}% saved
                        </span>
                      )}
                    </div>
                  )}

                  {job.errorMessage && (
                    <p className="text-xs text-amber-300/90">{job.errorMessage}</p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {(job.status === 'interrupted' ||
                      job.status === 'failed' ||
                      job.status === 'cancelled') &&
                      videoRef?.originalFileRef && (
                        <button
                          type="button"
                          disabled={running}
                          onClick={() => handleRestartJob(job)}
                          className="btn-secondary min-h-[36px] px-3 py-1 text-xs"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Restart Job</span>
                        </button>
                      )}

                    {job.status === 'completed' && videoRef && (
                      <button
                        type="button"
                        onClick={() => onPlayVideo(videoRef)}
                        className="btn-primary min-h-[36px] px-3 py-1 text-xs"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Play Compressed</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
