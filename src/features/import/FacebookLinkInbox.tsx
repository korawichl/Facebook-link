import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  ExternalLink,
  FileVideo,
  Link2,
  Lock,
  Search,
  Trash2,
} from 'lucide-react';
import type { CategoryRecord, FolderRecord, VideoRecord } from '../../types/models';
import { createFacebookLinkEntry, deleteVideoEntry } from '../../services/videoService';
import { getLinkTypeLabel, validateFacebookUrl } from '../../utils/facebookUrl';
import { formatRelativeDate } from '../../utils/format';

interface FacebookLinkInboxProps {
  videos: VideoRecord[];
  categories: CategoryRecord[];
  folders: FolderRecord[];
  isOnline: boolean;
  onRefresh: () => Promise<void>;
  onAttachFileToLink: (video: VideoRecord) => void;
  onSelectVideo: (video: VideoRecord) => void;
}

export const FacebookLinkInbox: React.FC<FacebookLinkInboxProps> = ({
  videos,
  categories,
  folders,
  isOnline,
  onRefresh,
  onAttachFileToLink,
  onSelectVideo,
}) => {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [groupName, setGroupName] = useState('');
  const [categoryId, setCategoryId] = useState('cat_other');
  const [folderId, setFolderId] = useState<string>('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [isPrivateGroup, setIsPrivateGroup] = useState(true);
  const [showGuide, setShowGuide] = useState(false);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(
    null
  );

  // Inbox filters
  const [searchQuery, setSearchQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState('all');
  const [filterGroup, setFilterGroup] = useState('all');

  const urlCheck = useMemo(() => {
    if (!url.trim()) return null;
    return validateFacebookUrl(url);
  }, [url]);

  const savedLinks = useMemo(
    () => videos.filter((v) => Boolean(v.facebookUrl)),
    [videos]
  );

  const uniqueGroups = useMemo(() => {
    const groups = new Set<string>();
    for (const v of savedLinks) {
      if (v.groupName) groups.add(v.groupName);
    }
    return Array.from(groups).sort();
  }, [savedLinks]);

  const filteredLinks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return savedLinks
      .filter((v) => {
        if (filterCategory !== 'all' && v.categoryId !== filterCategory) return false;
        if (filterGroup !== 'all' && v.groupName !== filterGroup) return false;
        if (!q) return true;
        return (
          v.title.toLowerCase().includes(q) ||
          v.groupName.toLowerCase().includes(q) ||
          v.description.toLowerCase().includes(q) ||
          v.facebookUrl.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        // Show Waiting for Video File items first
        if (a.status === 'link_only' && b.status !== 'link_only') return -1;
        if (b.status === 'link_only' && a.status !== 'link_only') return 1;
        return b.importDate - a.importDate;
      });
  }, [savedLinks, searchQuery, filterCategory, filterGroup]);

  const availableFolders = useMemo(
    () => folders.filter((f) => !f.categoryId || f.categoryId === categoryId),
    [folders, categoryId]
  );

  const handlePasteClipboard = async () => {
    setFeedback(null);
    if (!navigator.clipboard?.readText) {
      setFeedback({
        type: 'error',
        text: 'Clipboard access is restricted in this browser. Tap the URL field and paste manually.',
      });
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrl(text.trim());
        const check = validateFacebookUrl(text.trim());
        if (check.valid && check.groupHint && !groupName) {
          setGroupName(check.groupHint);
        }
        if (check.likelyPrivateGroup) {
          setIsPrivateGroup(true);
        }
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Could not read clipboard automatically. Long-press the URL input to paste.',
      });
    }
  };

  const handleUrlChange = (value: string) => {
    setUrl(value);
    setFeedback(null);
    const check = validateFacebookUrl(value);
    if (check.valid) {
      if (check.groupHint && !groupName) {
        setGroupName(check.groupHint);
      }
      if (check.likelyPrivateGroup) {
        setIsPrivateGroup(true);
      }
    }
  };

  const handleSaveLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const check = validateFacebookUrl(url);
    if (!check.valid) {
      setFeedback({ type: 'error', text: check.error ?? 'Please enter a valid Facebook URL.' });
      return;
    }

    setSaving(true);
    try {
      const tags = tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      await createFacebookLinkEntry({
        facebookUrl: check.normalizedUrl,
        title: title.trim(),
        groupName: groupName.trim(),
        categoryId,
        folderId: folderId || null,
        description: description.trim(),
        tags,
        isPrivateGroupLink: isPrivateGroup,
      });

      setUrl('');
      setTitle('');
      setDescription('');
      setTagsText('');
      setFeedback({
        type: 'success',
        text: 'Link saved locally with status "Waiting for Video File". Import an authorized local video file whenever you are ready.',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save link.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteLink = async (video: VideoRecord) => {
    const confirmed = window.confirm(
      video.originalFileRef || video.compressedFileRef
        ? `Delete "${video.title}" and its locally stored video files? This cannot be undone.`
        : `Delete saved Facebook link "${video.title}"?`
    );
    if (!confirmed) return;
    await deleteVideoEntry(video.id);
    await onRefresh();
  };

  const categoryNameById = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories]
  );

  return (
    <div className="space-y-4">
      {/* Private Group Transparency Banner */}
      <div className="surface-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-500/15 text-blue-400">
              <Lock className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Private Facebook Group Workflow (Local-Only)
              </h2>
              <p className="mt-1 text-xs text-[#9aa4b6]">
                Saving a Facebook URL records the link and study metadata on your device. This app
                never extracts cookies, bypasses Facebook login, or downloads private videos.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowGuide((prev) => !prev)}
            className="shrink-0 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-blue-400"
          >
            {showGuide ? 'Hide steps' : 'How it works'}
          </button>
        </div>

        {showGuide && (
          <ol className="mt-3 space-y-1.5 border-t border-white/8 pt-3 text-xs text-[#b7c0d1]">
            <li>1. Open Facebook in your browser/app and enter your Private Study Group.</li>
            <li>2. Copy the video link (groups, watch, share/v, reel, permalink, or fb.watch).</li>
            <li>3. Paste and save it below — it gets status <strong className="text-amber-400">Waiting for Video File</strong>.</li>
            <li>4. Import an authorized local video file from your phone and link it to this saved entry.</li>
          </ol>
        )}
      </div>

      {/* Save Link Form */}
      <form onSubmit={handleSaveLink} className="surface-card space-y-3.5 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Save Facebook Video Link</h3>
          <span className="text-[11px] text-[#6c778c]">Stored locally in IndexedDB</span>
        </div>

        <div>
          <label htmlFor="fb-url-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
            Facebook Video URL
          </label>
          <div className="flex gap-2">
            <input
              id="fb-url-input"
              type="url"
              value={url}
              onChange={(e) => handleUrlChange(e.target.value)}
              placeholder="https://www.facebook.com/groups/... or fb.watch/..."
              className="input-field flex-1"
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              onClick={handlePasteClipboard}
              className="btn-secondary shrink-0 px-3"
              aria-label="Paste Facebook URL from clipboard"
            >
              <ClipboardPaste className="h-4 w-4" />
              <span className="hidden sm:inline">Paste</span>
            </button>
          </div>

          {urlCheck && (
            <div
              className={`mt-2 flex items-center gap-2 text-xs ${
                urlCheck.valid ? 'text-emerald-400' : 'text-red-400'
              }`}
            >
              {urlCheck.valid ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    Valid {getLinkTypeLabel(urlCheck.linkType)} URL
                    {urlCheck.likelyPrivateGroup ? ' (Private Group workflow ready)' : ''}
                  </span>
                </>
              ) : (
                <>
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{urlCheck.error}</span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="fb-title-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Study Title
            </label>
            <input
              id="fb-title-input"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Calculus II — Integration by Parts"
              className="input-field"
            />
          </div>
          <div>
            <label htmlFor="fb-group-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Facebook Group Name
            </label>
            <input
              id="fb-group-input"
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="e.g., Engineering Math Study Group"
              className="input-field"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="fb-cat-select" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Subject Category
            </label>
            <select
              id="fb-cat-select"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setFolderId('');
              }}
              className="input-field"
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="fb-folder-select" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
              Folder (Optional)
            </label>
            <select
              id="fb-folder-select"
              value={folderId}
              onChange={(e) => setFolderId(e.target.value)}
              className="input-field"
            >
              <option value="">No folder</option>
              {availableFolders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="fb-desc-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
            Notes / Description
          </label>
          <textarea
            id="fb-desc-input"
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Key formulas, chapter numbers, or lecturer notes..."
            className="input-field min-h-[72px] resize-y py-2.5"
          />
        </div>

        <div>
          <label htmlFor="fb-tags-input" className="mb-1.5 block text-xs font-medium text-[#9aa4b6]">
            Tags (comma-separated)
          </label>
          <input
            id="fb-tags-input"
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="midterm, lecture-3, calculus"
            className="input-field"
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 text-xs text-[#b7c0d1]">
          <input
            type="checkbox"
            checked={isPrivateGroup}
            onChange={(e) => setIsPrivateGroup(e.target.checked)}
            className="h-4 w-4 rounded border-white/20 bg-[#11141c] accent-blue-500"
          />
          <span>This link is from a Private Facebook Group (mark as Waiting for Video File)</span>
        </label>

        {feedback && (
          <div
            role="status"
            className={`rounded-xl border px-3 py-2.5 text-xs ${
              feedback.type === 'error'
                ? 'border-red-500/30 bg-red-500/10 text-red-300'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !url.trim()}
          className="btn-primary w-full"
        >
          <Link2 className="h-4 w-4" />
          <span>{saving ? 'Saving locally...' : 'Save to Facebook Link Inbox'}</span>
        </button>
      </form>

      {/* Saved Links Inbox List */}
      <div className="surface-card space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">
            Saved Facebook Links ({savedLinks.length})
          </h3>
          <span className="text-xs text-[#9aa4b6]">
            {savedLinks.filter((v) => v.status === 'link_only').length} waiting for file
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-[#6c778c]" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search links or groups..."
              className="input-field pl-9"
            />
          </div>

          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="input-field"
            aria-label="Filter saved links by category"
          >
            <option value="all">All Categories</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>

          <select
            value={filterGroup}
            onChange={(e) => setFilterGroup(e.target.value)}
            className="input-field"
            aria-label="Filter saved links by Facebook group"
          >
            <option value="all">All Groups</option>
            {uniqueGroups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>

        {filteredLinks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 p-6 text-center">
            <Link2 className="mx-auto h-7 w-7 text-[#6c778c]" />
            <p className="mt-2 text-sm font-medium text-[#d1d7e3]">No saved Facebook links yet</p>
            <p className="mt-1 text-xs text-[#6c778c]">
              Paste a Facebook group, watch, share, or reel URL above to queue it for offline study.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredLinks.map((video) => {
              const waiting = video.status === 'link_only' || video.status === 'missing_file';
              return (
                <div
                  key={video.id}
                  className="surface-elevated space-y-2.5 p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => onSelectVideo(video)}
                        className="truncate text-left text-sm font-semibold text-white hover:text-blue-400"
                      >
                        {video.title}
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#9aa4b6]">
                        {waiting ? (
                          <span className="rounded-md bg-amber-500/15 px-2 py-0.5 font-medium text-amber-300">
                            Waiting for Video File
                          </span>
                        ) : (
                          <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300">
                            Local File Linked
                          </span>
                        )}
                        <span className="rounded-md bg-white/5 px-2 py-0.5">
                          {categoryNameById.get(video.categoryId) ?? 'Other'}
                        </span>
                        {video.groupName && (
                          <span className="truncate rounded-md bg-blue-500/10 px-2 py-0.5 text-blue-300">
                            {video.groupName}
                          </span>
                        )}
                        <span>{formatRelativeDate(video.importDate)}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleDeleteLink(video)}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#6c778c] hover:bg-red-500/10 hover:text-red-400"
                      aria-label={`Delete ${video.title}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  {video.description && (
                    <p className="line-clamp-2 text-xs text-[#9aa4b6]">{video.description}</p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {waiting && (
                      <button
                        type="button"
                        onClick={() => onAttachFileToLink(video)}
                        className="btn-primary min-h-[38px] px-3 py-1.5 text-xs"
                      >
                        <FileVideo className="h-3.5 w-3.5" />
                        <span>Attach Local Video File</span>
                      </button>
                    )}

                    {isOnline ? (
                      <a
                        href={video.facebookUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-secondary min-h-[38px] px-3 py-1.5 text-xs"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>Open Facebook Link</span>
                      </a>
                    ) : (
                      <span className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/8 bg-white/4 px-3 py-1.5 text-xs text-[#6c778c]">
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>Online required to open Facebook</span>
                      </span>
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
