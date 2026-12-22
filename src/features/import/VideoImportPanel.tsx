import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileVideo,
  HardDrive,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  CategoryRecord,
  FolderRecord,
  StorageCapabilities,
  StorageQuotaInfo,
  VideoRecord,
} from '../../types/models';
import { importLocalVideoFile } from '../../services/videoService';
import { formatBytes } from '../../utils/format';
import { validateVideoFile } from '../../utils/videoProbe';

interface StagedFile {
  id: string;
  file: File;
  valid: boolean;
  warning?: string;
  error?: string;
  status: 'staged' | 'importing' | 'done' | 'duplicate' | 'error' | 'cancelled';
  progress: number;
  stageText: string;
  duplicateTitle?: string;
}

interface VideoImportPanelProps {
  categories: CategoryRecord[];
  folders: FolderRecord[];
  waitingLinks: VideoRecord[];
  preselectedTargetLink: VideoRecord | null;
  quota: StorageQuotaInfo | null;
  capabilities: StorageCapabilities | null;
  onClearTargetLink: () => void;
  onRefresh: () => Promise<void>;
  onOpenLibrary: () => void;
}

export const VideoImportPanel: React.FC<VideoImportPanelProps> = ({
  categories,
  folders,
  waitingLinks,
  preselectedTargetLink,
  quota,
  capabilities,
  onClearTargetLink,
  onRefresh,
  onOpenLibrary,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [stagedFiles, setStagedFiles] = useState<StagedFile[]>([]);
  const [targetVideoId, setTargetVideoId] = useState<string>(preselectedTargetLink?.id ?? '');
  const [categoryId, setCategoryId] = useState<string>(
    preselectedTargetLink?.categoryId ?? 'cat_other'
  );
  const [folderId, setFolderId] = useState<string>(preselectedTargetLink?.folderId ?? '');
  const [groupName, setGroupName] = useState<string>(preselectedTargetLink?.groupName ?? '');
  const [tagsText, setTagsText] = useState<string>('');
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  // Sync if user clicked "Attach Local Video File" from a saved Facebook link
  React.useEffect(() => {
    if (preselectedTargetLink) {
      setTargetVideoId(preselectedTargetLink.id);
      setCategoryId(preselectedTargetLink.categoryId);
      setFolderId(preselectedTargetLink.folderId ?? '');
      setGroupName(preselectedTargetLink.groupName);
    }
  }, [preselectedTargetLink]);

  const totalSelectedBytes = useMemo(
    () => stagedFiles.filter((f) => f.valid && f.status !== 'done').reduce((s, f) => s + f.file.size, 0),
    [stagedFiles]
  );

  const exceedsQuota =
    quota?.supported && quota.availableBytes > 0 && totalSelectedBytes > quota.availableBytes * 0.92;

  const availableFolders = useMemo(
    () => folders.filter((f) => !f.categoryId || f.categoryId === categoryId),
    [folders, categoryId]
  );

  const handleFilesSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const next: StagedFile[] = Array.from(fileList).map((file, idx) => {
      const check = validateVideoFile(file);
      return {
        id: `${Date.now()}_${idx}_${file.name}`,
        file,
        valid: check.valid,
        warning: check.warning,
        error: check.error,
        status: check.valid ? 'staged' : 'error',
        progress: 0,
        stageText: check.valid ? 'Ready to import' : check.error ?? 'Invalid file',
      };
    });
    setStagedFiles((prev) => [...prev, ...next]);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const removeStaged = (id: string) => {
    setStagedFiles((prev) => prev.filter((item) => item.id !== id));
  };

  const handleStartImport = async () => {
    const queue = stagedFiles.filter(
      (f) => f.valid && (f.status === 'staged' || f.status === 'duplicate' || f.status === 'error')
    );
    if (queue.length === 0) return;

    setIsImporting(true);
    const controller = new AbortController();
    abortRef.current = controller;

    const tags = tagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (controller.signal.aborted) {
        setStagedFiles((prev) =>
          prev.map((f) =>
            f.id === item.id ? { ...f, status: 'cancelled', stageText: 'Cancelled' } : f
          )
        );
        continue;
      }

      setStagedFiles((prev) =>
        prev.map((f) =>
          f.id === item.id
            ? { ...f, status: 'importing', progress: 5, stageText: 'Starting import...' }
            : f
        )
      );

      // Link only the first selected video to a chosen Facebook Link Inbox item
      const linkToId = i === 0 && targetVideoId ? targetVideoId : null;

      try {
        const res = await importLocalVideoFile({
          file: item.file,
          targetVideoId: linkToId,
          categoryId,
          folderId: folderId || null,
          groupName,
          tags,
          allowDuplicate,
          signal: controller.signal,
          onProgress: (percent, stageText) => {
            setStagedFiles((prev) =>
              prev.map((f) => (f.id === item.id ? { ...f, progress: percent, stageText } : f))
            );
          },
        });

        setStagedFiles((prev) =>
          prev.map((f) =>
            f.id === item.id
              ? {
                  ...f,
                  status: 'done',
                  progress: 100,
                  stageText: res.warning ? `Imported (${res.warning})` : 'Imported to local storage',
                }
              : f
          )
        );

        if (linkToId) {
          setTargetVideoId('');
          onClearTargetLink();
        }
      } catch (err) {
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        const msg = err instanceof Error ? err.message : 'Import failed';
        if (msg.startsWith('DUPLICATE_DETECTED:')) {
          const dupTitle = msg.split(':').slice(2).join(':');
          setStagedFiles((prev) =>
            prev.map((f) =>
              f.id === item.id
                ? {
                    ...f,
                    status: 'duplicate',
                    duplicateTitle: dupTitle,
                    stageText: `Duplicate of "${dupTitle}". Enable "Allow duplicates" to import anyway.`,
                  }
                : f
            )
          );
        } else {
          setStagedFiles((prev) =>
            prev.map((f) =>
              f.id === item.id
                ? {
                    ...f,
                    status: isAbort ? 'cancelled' : 'error',
                    stageText: isAbort ? 'Cancelled by user' : msg,
                  }
                : f
            )
          );
        }
      }
    }

    abortRef.current = null;
    setIsImporting(false);
    await onRefresh();
  };

  const handleCancelImport = () => {
    abortRef.current?.abort();
  };

  const doneCount = stagedFiles.filter((f) => f.status === 'done').length;

  return (
    <div className="space-y-4">
      {/* Linked Target Banner */}
      {targetVideoId && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-blue-500/30 bg-blue-500/10 p-3.5">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-blue-300">
              Linking video to saved Facebook URL
            </p>
            <p className="truncate text-sm font-medium text-white">
              {waitingLinks.find((v) => v.id === targetVideoId)?.title ?? 'Selected inbox item'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setTargetVideoId('');
              onClearTargetLink();
            }}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-white"
            aria-label="Clear selected link target"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Picker Card */}
      <div className="surface-card space-y-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white">Mobile Video Import Center</h2>
            <p className="mt-1 text-xs text-[#9aa4b6]">
              Copies MP4, MOV, WEBM, or MKV files directly into local{' '}
              <span className="font-medium text-[#d1d7e3]">
                {capabilities?.activeBackend === 'opfs' ? 'OPFS' : 'IndexedDB'}
              </span>{' '}
              storage on this device. Original files outside the app are never modified.
            </p>
          </div>
        </div>

        <input
          ref={fileInputRef}
          id="mobile-video-file-input"
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
          multiple={!targetVideoId}
          onChange={(e) => handleFilesSelected(e.target.files)}
          className="hidden"
        />

        <button
          type="button"
          disabled={isImporting}
          onClick={() => fileInputRef.current?.click()}
          className="flex w-full cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-blue-500/40 bg-blue-500/[0.06] px-4 py-7 text-center transition hover:bg-blue-500/10 disabled:opacity-50"
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-400">
            <Upload className="h-6 w-6" />
          </div>
          <span className="mt-3 text-sm font-semibold text-white">
            {targetVideoId ? 'Select Video File to Link' : 'Select Video Files from Device'}
          </span>
          <span className="mt-1 text-xs text-[#9aa4b6]">
            Android &amp; iOS File Picker • MP4, MOV, WEBM, MKV • Multi-select supported
          </span>
        </button>

        {/* Link & Organization options */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="imp-link-select" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Link to Saved Facebook URL (Optional)
            </label>
            <select
              id="imp-link-select"
              value={targetVideoId}
              onChange={(e) => setTargetVideoId(e.target.value)}
              disabled={isImporting}
              className="input-field"
            >
              <option value="">Create new library entry</option>
              {waitingLinks.map((link) => (
                <option key={link.id} value={link.id}>
                  [Waiting] {link.title}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="imp-cat-select" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Subject Category
            </label>
            <select
              id="imp-cat-select"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setFolderId('');
              }}
              disabled={isImporting}
              className="input-field"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="imp-folder-select" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Folder (Optional)
            </label>
            <select
              id="imp-folder-select"
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
              disabled={isImporting}
              className="input-field"
            >
              <option value="">No folder</option>
              {availableFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="imp-group-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Group / Source Label (Optional)
            </label>
            <input
              id="imp-group-input"
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              disabled={isImporting}
              placeholder="e.g., Physics 101 Group"
              className="input-field"
            />
          </div>
        </div>

        <div>
          <label htmlFor="imp-tags-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
            Tags (comma-separated)
          </label>
          <input
            id="imp-tags-input"
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            disabled={isImporting}
            placeholder="exam-review, chapter-4"
            className="input-field"
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 text-xs text-[#b7c0d1]">
          <input
            type="checkbox"
            checked={allowDuplicate}
            onChange={(e) => setAllowDuplicate(e.target.checked)}
            disabled={isImporting}
            className="h-4 w-4 rounded border-white/20 bg-[#11141c] accent-blue-500"
          />
          <span>Allow importing duplicate files (skip duplicate fingerprint guard)</span>
        </label>
      </div>

      {/* Storage Requirement Preview */}
      {stagedFiles.length > 0 && (
        <div className="surface-card space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <HardDrive className="h-4 w-4 text-blue-400" />
              <span>Import Queue ({stagedFiles.length})</span>
            </div>
            <div className="text-xs text-[#9aa4b6]">
              Storage required:{' '}
              <strong className="text-white">{formatBytes(totalSelectedBytes)}</strong>
              {quota?.supported && (
                <span> • Free est: {formatBytes(quota.availableBytes)}</span>
              )}
            </div>
          </div>

          {exceedsQuota && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Selected files exceed estimated available browser storage. Remove some files or free
                up storage in Settings before importing.
              </span>
            </div>
          )}

          {capabilities?.activeBackend === 'indexeddb-fallback' && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                OPFS is unavailable in this browser — using IndexedDB Blob fallback (250 MB per-file
                safety limit).
              </span>
            </div>
          )}

          <div className="space-y-2.5">
            {stagedFiles.map((item) => (
              <div key={item.id} className="surface-elevated space-y-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <FileVideo className="mt-0.5 h-4 w-4 shrink-0 text-blue-400" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-white">{item.file.name}</p>
                      <p className="text-xs text-[#9aa4b6]">
                        {formatBytes(item.file.size)} • {item.stageText}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {item.status === 'done' && (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    )}
                    {(item.status === 'error' || item.status === 'duplicate') && (
                      <XCircle className="h-4 w-4 text-red-400" />
                    )}
                    {!isImporting && (
                      <button
                        type="button"
                        onClick={() => removeStaged(item.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[#6c778c] hover:bg-white/5 hover:text-white"
                        aria-label={`Remove ${item.file.name}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                {item.warning && item.status === 'staged' && (
                  <p className="text-[11px] text-amber-300">{item.warning}</p>
                )}

                {(item.status === 'importing' || item.status === 'done') && (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full rounded-full transition-all ${
                        item.status === 'done' ? 'bg-emerald-500' : 'bg-blue-500'
                      }`}
                      style={{ width: `${item.progress}%` }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            {isImporting ? (
              <button
                type="button"
                onClick={handleCancelImport}
                className="btn-danger flex-1"
              >
                <XCircle className="h-4 w-4" />
                <span>Cancel Import</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleStartImport}
                  disabled={
                    exceedsQuota ||
                    stagedFiles.every((f) => f.status === 'done' || !f.valid)
                  }
                  className="btn-primary flex-1"
                >
                  <Upload className="h-4 w-4" />
                  <span>
                    Import {stagedFiles.filter((f) => f.valid && f.status !== 'done').length} Video
                    {stagedFiles.filter((f) => f.valid && f.status !== 'done').length === 1
                      ? ''
                      : 's'}{' '}
                    Locally
                  </span>
                </button>
                {doneCount > 0 && (
                  <button
                    type="button"
                    onClick={onOpenLibrary}
                    className="btn-secondary"
                  >
                    Open Library
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
