import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cpu,
  Download,
  FileJson,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { compressionEngine } from '../../services/compressionEngine';
import { storageManager } from '../../storage/storageManager';
import type {
  IntegrityReport,
  StorageCapabilities,
  StorageQuotaInfo,
  VideoRecord,
} from '../../types/models';
import { formatBytes } from '../../utils/format';

interface SettingsViewProps {
  videos: VideoRecord[];
  quota: StorageQuotaInfo | null;
  capabilities: StorageCapabilities | null;
  isOnline: boolean;
  canInstallPwa: boolean;
  onInstallPwa: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  videos,
  quota,
  capabilities,
  isOnline,
  canInstallPwa,
  onInstallPwa,
  onRefresh,
}) => {
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);
  const [integrityReport, setIntegrityReport] = useState<IntegrityReport | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [selectedZipIds, setSelectedZipIds] = useState<string[]>([]);
  const [zipProgress, setZipProgress] = useState(0);
  const [confirmClearStep, setConfirmClearStep] = useState(false);

  const readyVideos = useMemo(
    () => videos.filter((v) => v.status === 'ready' && (v.originalFileRef || v.compressedFileRef)),
    [videos]
  );

  const selectedZipBytes = useMemo(() => {
    const idSet = new Set(selectedZipIds);
    return readyVideos
      .filter((v) => idSet.has(v.id))
      .reduce((acc, v) => {
        const ref =
          v.activeVersion === 'compressed' && v.compressedFileRef
            ? v.compressedFileRef
            : v.originalFileRef ?? v.compressedFileRef;
        return acc + (ref?.size ?? 0);
      }, 0);
  }, [readyVideos, selectedZipIds]);

  const handleRequestPersist = async () => {
    setBusyAction('persist');
    setStatusMsg(null);
    try {
      const res = await storageManager.requestPersistentStorage();
      if (!res.supported) {
        setStatusMsg({
          type: 'warning',
          text: 'This browser does not expose navigator.storage.persist(). Keep manual backups of important study videos.',
        });
      } else if (res.granted) {
        setStatusMsg({
          type: 'success',
          text: 'Persistent storage permission granted. Your browser is less likely to evict local videos automatically, though OS low-space cleanup can still clear data.',
        });
      } else {
        setStatusMsg({
          type: 'warning',
          text: 'Persistent storage was not granted yet. Installing the app as a PWA (Add to Home Screen) often increases persistence priority.',
        });
      }
      await onRefresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleIntegrityCheck = async () => {
    setBusyAction('integrity');
    setStatusMsg(null);
    try {
      const report = await storageManager.runIntegrityCheck();
      setIntegrityReport(report);
      await onRefresh();
      setStatusMsg({
        type: report.missingFiles.length > 0 ? 'warning' : 'success',
        text: `Integrity check complete: ${report.healthyVideos}/${report.totalVideos} entries healthy, ${report.missingFiles.length} missing files, ${report.orphanedKeys.length} orphaned files, ${report.tempFilesCount} temp files.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Integrity check failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCleanup = async () => {
    setBusyAction('cleanup');
    setStatusMsg(null);
    try {
      const res = await storageManager.cleanupStorage(true);
      await onRefresh();
      setStatusMsg({
        type: 'success',
        text: `Cleaned ${res.tempRemoved} temporary files and ${res.orphansRemoved} orphaned files (${formatBytes(res.bytesFreed)} freed). Referenced originals were not touched.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Cleanup failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportJson = async () => {
    setBusyAction('export_json');
    setStatusMsg(null);
    try {
      await storageManager.exportMetadataJson();
      setStatusMsg({
        type: 'success',
        text: 'Metadata JSON backup downloaded. Remember: video binary files must be exported separately or via ZIP.',
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'JSON export failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreJsonFile = async (file: File | undefined) => {
    if (!file) return;
    setBusyAction('restore_json');
    setStatusMsg(null);
    try {
      const text = await file.text();
      const res = await storageManager.restoreMetadataJson(text);
      await onRefresh();
      setStatusMsg({
        type: 'success',
        text: `Restored ${res.videosAdded} entries, ${res.categoriesAdded} categories, ${res.foldersAdded} folders, ${res.tagsAdded} tags (${res.videosSkippedDuplicates} duplicates skipped). Re-import video files to attach binaries on this device.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'JSON restore failed.',
      });
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
      setBusyAction(null);
    }
  };

  const toggleZipSelection = (id: string) => {
    setSelectedZipIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleExportZip = async () => {
    const selected = readyVideos.filter((v) => selectedZipIds.includes(v.id));
    if (selected.length === 0) return;
    setBusyAction('export_zip');
    setZipProgress(5);
    setStatusMsg(null);
    try {
      const res = await storageManager.exportCollectionZip(selected, (pct) => setZipProgress(pct));
      setStatusMsg({
        type: 'success',
        text: `ZIP backup downloaded with ${res.includedCount} video${res.includedCount === 1 ? '' : 's'} and metadata.json.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'ZIP export failed.',
      });
    } finally {
      setBusyAction(null);
      setZipProgress(0);
    }
  };

  const handleWarmOfflineFfmpeg = async () => {
    setBusyAction('warm_ffmpeg');
    setStatusMsg(null);
    try {
      const res = await compressionEngine.warmOfflineEngineCache();
      setStatusMsg({
        type: res.ok ? 'success' : 'warning',
        text: res.message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearAllData = async () => {
    setBusyAction('clear_all');
    setStatusMsg(null);
    try {
      await storageManager.clearAllLocalData();
      setConfirmClearStep(false);
      setSelectedZipIds([]);
      setIntegrityReport(null);
      await onRefresh();
      setStatusMsg({
        type: 'warning',
        text: 'All local videos, thumbnails, metadata, and watch history have been permanently deleted from this device.',
      });
    } catch (err) {
      setStatusMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to clear local data.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-white">
          Settings, Storage &amp; Backup
        </h1>
        <p className="text-xs text-[#9aa4b6]">
          Local storage persistence, manual backup/restore, offline mode, and device diagnostics
        </p>
      </div>

      {statusMsg && (
        <div
          role="status"
          className={`rounded-2xl border px-4 py-3 text-xs ${
            statusMsg.type === 'error'
              ? 'border-red-500/35 bg-red-500/10 text-red-200'
              : statusMsg.type === 'warning'
                ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* 1. Local Storage Dashboard & Persistence */}
      <section className="surface-card space-y-4 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-blue-400" />
            <h2 className="text-sm font-semibold text-white">Local Storage Dashboard</h2>
          </div>
          <span
            className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
              capabilities?.activeBackend === 'opfs'
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            {capabilities?.activeBackend === 'opfs' ? 'OPFS Active' : 'IndexedDB Fallback'}
          </span>
        </div>

        {/* Utilization Bar */}
        <div className="space-y-2">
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
          <div className="flex flex-wrap justify-between gap-2 text-xs text-[#9aa4b6]">
            <span>
              Browser Usage:{' '}
              <strong className="text-white">{formatBytes(quota?.usageBytes ?? 0)}</strong>
              {quota?.supported ? ` / ${formatBytes(quota.quotaBytes)}` : ''}
            </span>
            <span>
              Estimated Free:{' '}
              <strong className="text-white">
                {quota?.supported ? formatBytes(quota.availableBytes) : 'Unavailable'}
              </strong>
            </span>
          </div>
        </div>

        {/* Layer Breakdown */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="surface-elevated p-3">
            <p className="text-[11px] text-[#6c778c]">Originals</p>
            <p className="mt-0.5 text-sm font-semibold text-white">
              {formatBytes(quota?.breakdown.originalsBytes ?? 0)}
            </p>
          </div>
          <div className="surface-elevated p-3">
            <p className="text-[11px] text-[#6c778c]">Compressed</p>
            <p className="mt-0.5 text-sm font-semibold text-blue-400">
              {formatBytes(quota?.breakdown.compressedBytes ?? 0)}
            </p>
          </div>
          <div className="surface-elevated p-3">
            <p className="text-[11px] text-[#6c778c]">Thumbnails</p>
            <p className="mt-0.5 text-sm font-semibold text-white">
              {formatBytes(quota?.breakdown.thumbnailsBytes ?? 0)}
            </p>
          </div>
          <div className="surface-elevated p-3">
            <p className="text-[11px] text-[#6c778c]">Temp Files</p>
            <p className="mt-0.5 text-sm font-semibold text-amber-300">
              {formatBytes(quota?.breakdown.tempBytes ?? 0)}
            </p>
          </div>
        </div>

        {/* Persistence Warning & Action */}
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/[0.07] p-3 text-xs text-amber-200/90">
          <p className="font-semibold text-amber-200">
            Storage Persistence Notice ({quota?.isPersisted ? 'Granted' : 'Not Yet Granted'})
          </p>
          <p className="mt-1">
            All files stay strictly on your device. However, mobile operating systems (especially
            iOS Safari and low-storage Android devices) may still clear browser storage if device
            free space runs critically low. Locally stored files are never guaranteed permanent —
            create manual backups regularly.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleRequestPersist}
            className="btn-primary flex-1 text-xs"
          >
            <ShieldCheck className="h-4 w-4" />
            <span>
              {quota?.isPersisted
                ? 'Persistent Storage Active'
                : 'Request Persistent Storage'}
            </span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleIntegrityCheck}
            className="btn-secondary text-xs"
          >
            <Wrench className="h-4 w-4" />
            <span>Integrity Check</span>
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleCleanup}
            className="btn-secondary text-xs"
          >
            <RefreshCw className="h-4 w-4" />
            <span>Clean Temp &amp; Orphans</span>
          </button>
        </div>

        {integrityReport && (
          <div className="surface-elevated space-y-1.5 p-3 text-xs text-[#cfd6e4]">
            <p className="font-semibold text-white">Last Integrity Report</p>
            <p>
              Healthy entries: {integrityReport.healthyVideos} / {integrityReport.totalVideos} ·
              Missing files: {integrityReport.missingFiles.length} · Orphaned keys:{' '}
              {integrityReport.orphanedKeys.length} · Temp files: {integrityReport.tempFilesCount} (
              {formatBytes(integrityReport.tempFilesBytes)})
            </p>
            {integrityReport.missingFiles.map((issue, idx) => (
              <p key={idx} className="text-red-300">
                • Missing {issue.field} for &ldquo;{issue.title}&rdquo; ({issue.key})
              </p>
            ))}
          </div>
        )}
      </section>

      {/* 2. Manual Backup & Restore */}
      <section className="surface-card space-y-3.5 p-4">
        <div className="flex items-center gap-2">
          <Archive className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-white">Manual Local Backup &amp; Restore</h2>
        </div>
        <p className="text-xs text-[#9aa4b6]">
          Cloud backup is intentionally disabled. Backing up your study library is your
          responsibility — export metadata JSON, individual videos, or a ZIP archive directly to
          your phone or external drive.
        </p>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleExportJson}
            className="btn-secondary text-xs"
          >
            <FileJson className="h-4 w-4 text-blue-400" />
            <span>Export Metadata (JSON)</span>
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => restoreInputRef.current?.click()}
            className="btn-secondary text-xs"
          >
            <Upload className="h-4 w-4 text-emerald-400" />
            <span>Restore Metadata (JSON)</span>
          </button>
          <input
            ref={restoreInputRef}
            type="file"
            accept="application/json,.json"
            onChange={(e) => void handleRestoreJsonFile(e.target.files?.[0])}
            className="hidden"
          />
        </div>

        {/* ZIP Collection Export */}
        <div className="surface-elevated space-y-2.5 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">
              Export Selected Videos as ZIP (400 MB mobile RAM guard)
            </span>
            <span className="text-[11px] text-[#9aa4b6]">
              {selectedZipIds.length} selected ({formatBytes(selectedZipBytes)})
            </span>
          </div>

          {readyVideos.length === 0 ? (
            <p className="text-xs text-[#6c778c]">
              No local video files available to pack into a ZIP archive yet.
            </p>
          ) : (
            <>
              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                {readyVideos.map((v) => {
                  const checked = selectedZipIds.includes(v.id);
                  const size =
                    v.activeVersion === 'compressed' && v.compressedSize > 0
                      ? v.compressedSize
                      : v.originalSize;
                  return (
                    <label
                      key={v.id}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-2 text-xs"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleZipSelection(v.id)}
                          className="h-4 w-4 accent-blue-500"
                        />
                        <span className="truncate text-[#e2e7f1]">{v.title}</span>
                      </span>
                      <span className="shrink-0 text-[11px] text-[#8a94a8]">
                        {formatBytes(size)}
                      </span>
                    </label>
                  );
                })}
              </div>

              {zipProgress > 0 && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-blue-500"
                    style={{ width: `${zipProgress}%` }}
                  />
                </div>
              )}

              <button
                type="button"
                disabled={selectedZipIds.length === 0 || busyAction !== null}
                onClick={handleExportZip}
                className="btn-primary w-full text-xs"
              >
                <Download className="h-4 w-4" />
                <span>
                  {busyAction === 'export_zip'
                    ? `Building ZIP (${zipProgress}%)...`
                    : `Download ZIP (${selectedZipIds.length} Videos + metadata.json)`}
                </span>
              </button>
            </>
          )}
        </div>
      </section>

      {/* 3. Offline Mode & PWA Installation */}
      <section className="surface-card space-y-3.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isOnline ? (
              <Wifi className="h-4 w-4 text-emerald-400" />
            ) : (
              <WifiOff className="h-4 w-4 text-amber-400" />
            )}
            <h2 className="text-sm font-semibold text-white">Offline Mode &amp; PWA</h2>
          </div>
          <span
            className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
              isOnline
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            {isOnline ? 'Online' : 'Offline Mode'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <div className="surface-elevated p-3 text-xs">
            <p className="font-semibold text-emerald-300">Works 100% Offline</p>
            <ul className="mt-1.5 space-y-1 text-[#b7c0d1]">
              <li>• Watch all locally stored videos &amp; resume position</li>
              <li>• Browse, search, filter &amp; organize library</li>
              <li>• View watch history &amp; saved Facebook metadata</li>
              <li>• Local FFmpeg.wasm compression (once cached)</li>
              <li>• Export local JSON/video backups</li>
            </ul>
          </div>
          <div className="surface-elevated p-3 text-xs">
            <p className="font-semibold text-blue-300">Requires Internet (Online-Only)</p>
            <ul className="mt-1.5 space-y-1 text-[#b7c0d1]">
              <li>• Opening original Facebook URLs in browser/app</li>
              <li>• Initial PWA installation &amp; FFmpeg engine caching</li>
              <li>• Note: Facebook pages &amp; login sessions are NEVER cached by this Service Worker</li>
            </ul>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={handleWarmOfflineFfmpeg}
            className="btn-secondary flex-1 text-xs"
          >
            <Cpu className="h-4 w-4 text-blue-400" />
            <span>
              {busyAction === 'warm_ffmpeg'
                ? 'Caching FFmpeg.wasm...'
                : 'Cache Compression Engine for Offline Use (~34 MB)'}
            </span>
          </button>

          {canInstallPwa && (
            <button type="button" onClick={() => void onInstallPwa()} className="btn-primary text-xs">
              <Smartphone className="h-4 w-4" />
              <span>Install PWA</span>
            </button>
          )}
        </div>

        {capabilities?.platformHint === 'ios' && !capabilities.isStandalonePwa && (
          <p className="text-[11px] text-[#9aa4b6]">
            iPhone / iPad Tip: Tap Safari&rsquo;s <strong>Share</strong> button →{' '}
            <strong>Add to Home Screen</strong> to install as an offline PWA.
          </p>
        )}
      </section>

      {/* 4. Device Capabilities & Android/iOS Compatibility Record */}
      <section className="surface-card space-y-3.5 p-4">
        <div className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-white">
            Device Capability &amp; Mobile Compatibility
          </h2>
        </div>

        {capabilities && (
          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
            {[
              ['OPFS Writable', capabilities.opfsWritable],
              ['IndexedDB', capabilities.indexedDbSupported],
              ['Storage Estimate', capabilities.storageEstimateSupported],
              ['Storage Persist', capabilities.storagePersistSupported],
              ['WebAssembly', capabilities.wasmSupported],
              ['Web Workers', capabilities.workerSupported],
              ['Picture-in-Picture', capabilities.pictureInPictureSupported],
              ['Installed PWA', capabilities.isStandalonePwa],
            ].map(([label, ok]) => (
              <div
                key={String(label)}
                className="surface-elevated flex items-center justify-between gap-2 px-3 py-2"
              >
                <span className="text-[#9aa4b6]">{String(label)}</span>
                {ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                )}
              </div>
            ))}
          </div>
        )}

        {capabilities?.fallbackReason && (
          <p className="text-xs text-amber-300">{capabilities.fallbackReason}</p>
        )}

        {/* Separate Android vs iOS Compatibility Reference */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[11px]">
            <thead>
              <tr className="border-b border-white/10 text-[#9aa4b6]">
                <th className="py-2 pr-2 font-semibold">Feature</th>
                <th className="py-2 pr-2 font-semibold">Android (Chrome / PWA)</th>
                <th className="py-2 font-semibold">iPhone (Safari / Home Screen)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6 text-[#cfd6e4]">
              <tr>
                <td className="py-2 pr-2 font-medium text-white">Local Storage</td>
                <td className="py-2 pr-2">OPFS (large files) + IDB</td>
                <td className="py-2">OPFS on iOS 16.4+ / IDB fallback</td>
              </tr>
              <tr>
                <td className="py-2 pr-2 font-medium text-white">Video Import</td>
                <td className="py-2 pr-2">MP4, MOV, WEBM, MKV (multi)</td>
                <td className="py-2">MP4, MOV (MKV needs compress)</td>
              </tr>
              <tr>
                <td className="py-2 pr-2 font-medium text-white">FFmpeg.wasm</td>
                <td className="py-2 pr-2">Foreground worker (single-thread)</td>
                <td className="py-2">Foreground only; keep files &lt;250 MB</td>
              </tr>
              <tr>
                <td className="py-2 pr-2 font-medium text-white">Background Jobs</td>
                <td className="py-2 pr-2">May pause when screen off</td>
                <td className="py-2">Suspended by iOS; auto-flagged</td>
              </tr>
              <tr>
                <td className="py-2 pr-2 font-medium text-white">Offline Playback</td>
                <td className="py-2 pr-2">Full HTML5 + PiP + Fullscreen</td>
                <td className="py-2">Full HTML5 + webkitFullscreen</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Privacy, Security & Clear All Local Data */}
      <section className="surface-card space-y-3 border-red-500/20 p-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-white">Privacy &amp; Danger Zone</h2>
        </div>
        <p className="text-xs text-[#9aa4b6]">
          Zero cloud storage, zero account login, zero analytics tracking, zero Facebook cookie or
          credential access. Clearing browser site data or clicking below permanently erases all
          locally stored videos on this device.
        </p>

        {!confirmClearStep ? (
          <button
            type="button"
            onClick={() => setConfirmClearStep(true)}
            className="btn-danger w-full text-xs"
          >
            <Trash2 className="h-4 w-4" />
            <span>Clear All Local Data...</span>
          </button>
        ) : (
          <div className="space-y-2.5 rounded-xl border border-red-500/40 bg-red-500/10 p-3.5">
            <p className="text-xs font-semibold text-red-200">
              Permanently delete ALL {videos.length} entries and every locally stored video file?
            </p>
            <p className="text-[11px] text-red-200/80">
              There is no cloud backup. Make sure you exported any videos or JSON metadata you want
              to keep first.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearStep(false)}
                className="btn-secondary flex-1 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={handleClearAllData}
                className="btn-danger flex-1 text-xs"
              >
                <Trash2 className="h-4 w-4" />
                <span>Yes, Erase Everything</span>
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
