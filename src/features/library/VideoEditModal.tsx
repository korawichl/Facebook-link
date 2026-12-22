import React, { useMemo, useState } from 'react';
import { Save, X } from 'lucide-react';
import { db, ensureTagsForVideo } from '../../db/database';
import type { CategoryRecord, FolderRecord, TagRecord, VideoRecord } from '../../types/models';
import { validateFacebookUrl } from '../../utils/facebookUrl';

interface VideoEditModalProps {
  video: VideoRecord;
  categories: CategoryRecord[];
  folders: FolderRecord[];
  currentTags: TagRecord[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export const VideoEditModal: React.FC<VideoEditModalProps> = ({
  video,
  categories,
  folders,
  currentTags,
  onClose,
  onSaved,
}) => {
  const [title, setTitle] = useState(video.title);
  const [description, setDescription] = useState(video.description);
  const [facebookUrl, setFacebookUrl] = useState(video.facebookUrl);
  const [groupName, setGroupName] = useState(video.groupName);
  const [categoryId, setCategoryId] = useState(video.categoryId);
  const [folderId, setFolderId] = useState(video.folderId ?? '');
  const [tagsText, setTagsText] = useState(currentTags.map((t) => t.name).join(', '));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const availableFolders = useMemo(
    () => folders.filter((f) => !f.categoryId || f.categoryId === categoryId),
    [folders, categoryId]
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    let normalizedUrl = '';
    let linkType: VideoRecord['facebookLinkType'] = 'none';
    if (facebookUrl.trim()) {
      const check = validateFacebookUrl(facebookUrl);
      if (!check.valid) {
        setError(check.error ?? 'Invalid Facebook URL.');
        return;
      }
      normalizedUrl = check.normalizedUrl;
      linkType = check.linkType;
    }

    setSaving(true);
    try {
      await db.videos.update(video.id, {
        title: title.trim() || video.title,
        description: description.trim(),
        facebookUrl: normalizedUrl,
        facebookLinkType: linkType,
        groupName: groupName.trim(),
        categoryId,
        folderId: folderId || null,
        updatedAt: Date.now(),
      });

      const tags = tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      await ensureTagsForVideo(video.id, tags);
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update metadata.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Edit Video Metadata"
    >
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/10 bg-[#161921] p-5 sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-bold text-white">Edit Video Metadata</h2>
          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/8 text-white"
            aria-label="Close edit modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-3.5">
          <div>
            <label htmlFor="edit-title" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
              Title
            </label>
            <input
              id="edit-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="input-field"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="edit-cat" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
                Category
              </label>
              <select
                id="edit-cat"
                value={categoryId}
                onChange={(e) => {
                  setCategoryId(e.target.value);
                  setFolderId('');
                }}
                className="input-field"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="edit-folder" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
                Folder
              </label>
              <select
                id="edit-folder"
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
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
          </div>

          <div>
            <label htmlFor="edit-group" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
              Facebook Group Name
            </label>
            <input
              id="edit-group"
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              className="input-field"
            />
          </div>

          <div>
            <label htmlFor="edit-url" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
              Original Facebook URL (Optional)
            </label>
            <input
              id="edit-url"
              type="url"
              value={facebookUrl}
              onChange={(e) => setFacebookUrl(e.target.value)}
              placeholder="https://www.facebook.com/groups/..."
              className="input-field"
            />
          </div>

          <div>
            <label htmlFor="edit-desc" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
              Description / Study Notes
            </label>
            <textarea
              id="edit-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="input-field min-h-[80px] resize-y py-2"
            />
          </div>

          <div>
            <label htmlFor="edit-tags" className="mb-1 block text-xs font-medium text-[#9aa4b6]">
              Tags (comma-separated)
            </label>
            <input
              id="edit-tags"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              className="input-field"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button type="button" onClick={onClose} className="btn-secondary flex-1">
              Cancel
            </button>
            <button type="submit" disabled={saving} className="btn-primary flex-1">
              <Save className="h-4 w-4" />
              <span>{saving ? 'Saving...' : 'Save Changes'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
