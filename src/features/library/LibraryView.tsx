import React, { useMemo, useState } from 'react';
import {
  Cpu,
  Download,
  Folder,
  FolderPlus,
  Heart,
  Pencil,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { VideoThumbnail } from '../../components/VideoThumbnail';
import { db } from '../../db/database';
import { deleteVideoEntry } from '../../services/videoService';
import { storageManager } from '../../storage/storageManager';
import type {
  CategoryRecord,
  FolderRecord,
  TagRecord,
  VideoRecord,
} from '../../types/models';
import {
  calcSavingsPercent,
  formatBytes,
  formatDuration,
  formatRelativeDate,
  formatResolution,
  generateId,
} from '../../utils/format';

type SortOption =
  | 'recent_added'
  | 'recent_watched'
  | 'title_asc'
  | 'size_desc'
  | 'duration_desc';

type StatusFilter = 'all' | 'ready' | 'link_only' | 'compressed' | 'favorites';

interface LibraryViewProps {
  videos: VideoRecord[];
  categories: CategoryRecord[];
  folders: FolderRecord[];
  tagsByVideoId: Record<string, TagRecord[]>;
  onRefresh: () => Promise<void>;
  onPlayVideo: (video: VideoRecord) => void;
  onEditVideo: (video: VideoRecord) => void;
  onCompressVideo: (video: VideoRecord) => void;
  onGoImportFile: () => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  videos,
  categories,
  folders,
  tagsByVideoId,
  onRefresh,
  onPlayVideo,
  onEditVideo,
  onCompressVideo,
  onGoImportFile,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedFolder, setSelectedFolder] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('recent_added');

  // Category & Folder Manager drawer toggle
  const [showOrgManager, setShowOrgManager] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderCatId, setNewFolderCatId] = useState<string>('');
  const [orgFeedback, setOrgFeedback] = useState<string | null>(null);

  const categoryById = useMemo(
    () => new Map(categories.map((c) => [c.id, c])),
    [categories]
  );

  const folderById = useMemo(
    () => new Map(folders.map((f) => [f.id, f])),
    [folders]
  );

  const visibleFolders = useMemo(() => {
    if (selectedCategory === 'all') return folders;
    return folders.filter((f) => !f.categoryId || f.categoryId === selectedCategory);
  }, [folders, selectedCategory]);

  const filteredVideos = useMemo(() => {
    const q = search.trim().toLowerCase();
    return videos
      .filter((v) => {
        if (selectedCategory !== 'all' && v.categoryId !== selectedCategory) return false;
        if (selectedFolder !== 'all' && v.folderId !== selectedFolder) return false;

        if (statusFilter === 'ready' && v.status !== 'ready') return false;
        if (statusFilter === 'link_only' && v.status !== 'link_only') return false;
        if (statusFilter === 'compressed' && !v.compressedFileRef) return false;
        if (statusFilter === 'favorites' && !v.isFavorite) return false;

        if (!q) return true;
        const tags = tagsByVideoId[v.id] ?? [];
        return (
          v.title.toLowerCase().includes(q) ||
          v.description.toLowerCase().includes(q) ||
          v.groupName.toLowerCase().includes(q) ||
          v.facebookUrl.toLowerCase().includes(q) ||
          tags.some((t) => t.name.includes(q))
        );
      })
      .sort((a, b) => {
        switch (sortBy) {
          case 'recent_watched':
            return (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0);
          case 'title_asc':
            return a.title.localeCompare(b.title);
          case 'size_desc':
            return b.originalSize + b.compressedSize - (a.originalSize + a.compressedSize);
          case 'duration_desc':
            return b.duration - a.duration;
          case 'recent_added':
          default:
            return b.importDate - a.importDate;
        }
      });
  }, [videos, selectedCategory, selectedFolder, statusFilter, sortBy, search, tagsByVideoId]);

  const handleToggleFavorite = async (video: VideoRecord) => {
    await db.videos.update(video.id, {
      isFavorite: !video.isFavorite,
      updatedAt: Date.now(),
    });
    await onRefresh();
  };

  const handleDelete = async (video: VideoRecord) => {
    const ok = window.confirm(
      `Delete "${video.title}" and all local video files attached to it? This cannot be undone.`
    );
    if (!ok) return;
    await deleteVideoEntry(video.id);
    await onRefresh();
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCategoryName.trim();
    if (!name) return;
    const dup = categories.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (dup) {
      setOrgFeedback(`Category "${name}" already exists.`);
      return;
    }
    await db.categories.add({
      id: generateId('cat'),
      name,
      color: '#3b82f6',
      isDefault: false,
      createdAt: Date.now(),
    });
    setNewCategoryName('');
    setOrgFeedback(`Created category "${name}".`);
    await onRefresh();
  };

  const handleRenameCategory = async (cat: CategoryRecord) => {
    const next = window.prompt('Rename category:', cat.name)?.trim();
    if (!next || next === cat.name) return;
    await db.categories.update(cat.id, { name: next });
    await onRefresh();
  };

  const handleDeleteCategory = async (cat: CategoryRecord) => {
    if (cat.id === 'cat_other') return;
    const ok = window.confirm(
      `Delete category "${cat.name}"? Videos in this category will be moved to "Other".`
    );
    if (!ok) return;
    await db.transaction('rw', [db.videos, db.categories, db.folders], async () => {
      await db.videos.where('categoryId').equals(cat.id).modify({ categoryId: 'cat_other' });
      await db.folders.where('categoryId').equals(cat.id).modify({ categoryId: null });
      await db.categories.delete(cat.id);
    });
    if (selectedCategory === cat.id) setSelectedCategory('all');
    await onRefresh();
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name) return;
    const now = Date.now();
    await db.folders.add({
      id: generateId('fld'),
      name,
      categoryId: newFolderCatId || null,
      createdAt: now,
      updatedAt: now,
    });
    setNewFolderName('');
    setOrgFeedback(`Created folder "${name}".`);
    await onRefresh();
  };

  const handleRenameFolder = async (folder: FolderRecord) => {
    const next = window.prompt('Rename folder:', folder.name)?.trim();
    if (!next || next === folder.name) return;
    await db.folders.update(folder.id, { name: next, updatedAt: Date.now() });
    await onRefresh();
  };

  const handleDeleteFolder = async (folder: FolderRecord) => {
    const ok = window.confirm(
      `Delete folder "${folder.name}"? Videos inside will remain in your library.`
    );
    if (!ok) return;
    await db.transaction('rw', [db.videos, db.folders], async () => {
      await db.videos.where('folderId').equals(folder.id).modify({ folderId: null });
      await db.folders.delete(folder.id);
    });
    if (selectedFolder === folder.id) setSelectedFolder('all');
    await onRefresh();
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">Learning Library</h1>
          <p className="text-xs text-[#9aa4b6]">
            {filteredVideos.length} of {videos.length} study items · 100% offline searchable
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowOrgManager((prev) => !prev)}
          className="btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
        >
          <FolderPlus className="h-4 w-4 text-blue-400" />
          <span>Subjects &amp; Folders</span>
        </button>
      </div>

      {/* Category & Folder Manager */}
      {showOrgManager && (
        <div className="surface-card space-y-4 p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Manage Categories &amp; Folders</h2>
            <button
              type="button"
              onClick={() => setShowOrgManager(false)}
              className="text-xs text-blue-400"
            >
              Done
            </button>
          </div>

          {orgFeedback && (
            <p className="rounded-xl bg-blue-500/10 px-3 py-2 text-xs text-blue-300">
              {orgFeedback}
            </p>
          )}

          {/* Create Category */}
          <form onSubmit={handleCreateCategory} className="space-y-2">
            <label className="block text-xs font-medium text-[#9aa4b6]">New Subject Category</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="e.g., Biology, Electronics, Exam Prep"
                className="input-field flex-1"
              />
              <button type="submit" className="btn-primary shrink-0 px-3">
                <Plus className="h-4 w-4" />
                <span>Add</span>
              </button>
            </div>
          </form>

          {/* Existing Categories */}
          <div className="flex flex-wrap gap-2">
            {categories.map((cat) => (
              <div
                key={cat.id}
                className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#1c202b] px-2.5 py-1.5 text-xs text-white"
              >
                <span>{cat.name}</span>
                {cat.id !== 'cat_other' && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleRenameCategory(cat)}
                      className="text-[#9aa4b6] hover:text-white"
                      aria-label={`Rename category ${cat.name}`}
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    {!cat.isDefault && (
                      <button
                        type="button"
                        onClick={() => handleDeleteCategory(cat)}
                        className="text-[#9aa4b6] hover:text-red-400"
                        aria-label={`Delete category ${cat.name}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>

          {/* Create Folder */}
          <form onSubmit={handleCreateFolder} className="space-y-2 border-t border-white/8 pt-3">
            <label className="block text-xs font-medium text-[#9aa4b6]">New Study Folder</label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="text"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="e.g., Midterm Review, Week 1"
                className="input-field sm:col-span-1"
              />
              <select
                value={newFolderCatId}
                onChange={(e) => setNewFolderCatId(e.target.value)}
                className="input-field sm:col-span-1"
              >
                <option value="">All Categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button type="submit" className="btn-primary">
                <FolderPlus className="h-4 w-4" />
                <span>Create Folder</span>
              </button>
            </div>
          </form>

          {folders.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {folders.map((folder) => (
                <div
                  key={folder.id}
                  className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#1c202b] px-2.5 py-1.5 text-xs text-white"
                >
                  <Folder className="h-3.5 w-3.5 text-blue-400" />
                  <span>{folder.name}</span>
                  <button
                    type="button"
                    onClick={() => handleRenameFolder(folder)}
                    className="text-[#9aa4b6] hover:text-white"
                    aria-label={`Rename folder ${folder.name}`}
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteFolder(folder)}
                    className="text-[#9aa4b6] hover:text-red-400"
                    aria-label={`Delete folder ${folder.name}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Search + Sort + Status Controls */}
      <div className="surface-card space-y-3 p-3.5">
        <div className="relative">
          <Search className="pointer-events-none absolute top-3 left-3.5 h-4 w-4 text-[#6c778c]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search titles, groups, notes, or #tags..."
            className="input-field pl-10"
          />
        </div>

        {/* Category horizontal chips */}
        <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('all');
              setSelectedFolder('all');
            }}
            className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold ${
              selectedCategory === 'all'
                ? 'bg-blue-600 text-white'
                : 'bg-[#1c202b] text-[#9aa4b6] hover:text-white'
            }`}
          >
            All Subjects
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => {
                setSelectedCategory(cat.id);
                setSelectedFolder('all');
              }}
              className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                selectedCategory === cat.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#1c202b] text-[#9aa4b6] hover:text-white'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {/* Folder chips if any exist */}
        {visibleFolders.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            <Folder className="h-3.5 w-3.5 shrink-0 text-[#6c778c]" />
            <button
              type="button"
              onClick={() => setSelectedFolder('all')}
              className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                selectedFolder === 'all'
                  ? 'bg-white/15 text-white'
                  : 'bg-white/5 text-[#9aa4b6]'
              }`}
            >
              All Folders
            </button>
            {visibleFolders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onClick={() => setSelectedFolder(folder.id)}
                className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-medium ${
                  selectedFolder === folder.id
                    ? 'bg-blue-500/20 text-blue-300'
                    : 'bg-white/5 text-[#9aa4b6]'
                }`}
              >
                {folder.name}
              </button>
            ))}
          </div>
        )}

        {/* Filter & Sort Row */}
        <div className="grid grid-cols-2 gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="input-field min-h-[40px] py-1.5 text-xs"
            aria-label="Filter library by status"
          >
            <option value="all">Status: All Items</option>
            <option value="ready">Offline Ready Videos</option>
            <option value="link_only">Waiting for Video File</option>
            <option value="compressed">Compressed Only</option>
            <option value="favorites">Favorites Only</option>
          </select>

          <div className="relative">
            <SlidersHorizontal className="pointer-events-none absolute top-3 left-3 h-3.5 w-3.5 text-[#6c778c]" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="input-field min-h-[40px] py-1.5 pl-8 text-xs"
              aria-label="Sort videos"
            >
              <option value="recent_added">Sort: Recently Added</option>
              <option value="recent_watched">Sort: Recently Watched</option>
              <option value="title_asc">Sort: Title (A–Z)</option>
              <option value="size_desc">Sort: Largest File</option>
              <option value="duration_desc">Sort: Longest Duration</option>
            </select>
          </div>
        </div>
      </div>

      {/* Video Cards */}
      {filteredVideos.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center p-8 text-center">
          <p className="text-sm font-semibold text-white">No matching study videos</p>
          <p className="mt-1 max-w-xs text-xs text-[#9aa4b6]">
            {videos.length === 0
              ? 'Save a Facebook group link or import a local video file to build your offline learning library.'
              : 'Try clearing your search query or switching category filters.'}
          </p>
          {videos.length === 0 && (
            <button type="button" onClick={onGoImportFile} className="btn-primary mt-4">
              Go to Import Center
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredVideos.map((video) => {
            const cat = categoryById.get(video.categoryId);
            const folder = video.folderId ? folderById.get(video.folderId) : null;
            const tags = tagsByVideoId[video.id] ?? [];
            const canPlay = video.status === 'ready' && (video.originalFileRef || video.compressedFileRef);
            const watchPct =
              video.duration > 0
                ? Math.min(100, Math.round((video.lastPosition / video.duration) * 100))
                : 0;
            const savings = calcSavingsPercent(video.originalSize, video.compressedSize);

            return (
              <article key={video.id} className="surface-card overflow-hidden p-3.5">
                <div className="flex gap-3">
                  {/* Thumbnail */}
                  <button
                    type="button"
                    onClick={() => (canPlay ? onPlayVideo(video) : onEditVideo(video))}
                    className="group relative h-20 w-32 shrink-0 cursor-pointer overflow-hidden rounded-xl"
                    aria-label={canPlay ? `Play ${video.title}` : `Inspect ${video.title}`}
                  >
                    <VideoThumbnail
                      thumbnailRef={video.thumbnailRef}
                      status={video.status}
                      title={video.title}
                      durationLabel={video.duration > 0 ? formatDuration(video.duration) : undefined}
                      className="h-full w-full"
                    />
                    {canPlay && (
                      <div className="absolute inset-0 flex items-center justify-center bg-black/25 opacity-90 transition group-hover:bg-black/40">
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-600/90 text-white">
                          <Play className="ml-0.5 h-4 w-4" />
                        </div>
                      </div>
                    )}
                    {watchPct > 0 && (
                      <div className="absolute right-0 bottom-0 left-0 h-1 bg-white/20">
                        <div className="h-full bg-blue-500" style={{ width: `${watchPct}%` }} />
                      </div>
                    )}
                  </button>

                  {/* Metadata */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => (canPlay ? onPlayVideo(video) : onEditVideo(video))}
                        className="line-clamp-2 text-left text-sm font-semibold leading-snug text-white hover:text-blue-400"
                      >
                        {video.title}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleFavorite(video)}
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                          video.isFavorite
                            ? 'text-red-400'
                            : 'text-[#6c778c] hover:text-white'
                        }`}
                        aria-label={video.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                      >
                        <Heart
                          className="h-4 w-4"
                          fill={video.isFavorite ? 'currentColor' : 'none'}
                        />
                      </button>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[#9aa4b6]">
                      <span className="rounded bg-white/6 px-1.5 py-0.5 text-[#cfd6e4]">
                        {cat?.name ?? 'Other'}
                      </span>
                      {folder && (
                        <span className="rounded bg-blue-500/12 px-1.5 py-0.5 text-blue-300">
                          {folder.name}
                        </span>
                      )}
                      {video.status === 'link_only' && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-300">
                          Waiting for File
                        </span>
                      )}
                      {video.status === 'missing_file' && (
                        <span className="rounded bg-red-500/15 px-1.5 py-0.5 font-medium text-red-300">
                          File Missing
                        </span>
                      )}
                      {video.groupName && (
                        <span className="truncate max-w-[140px]">{video.groupName}</span>
                      )}
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#8590a5]">
                      {video.originalSize > 0 && (
                        <span>Orig: {formatBytes(video.originalSize)}</span>
                      )}
                      {video.compressedSize > 0 && (
                        <span className="text-emerald-400">
                          Comp: {formatBytes(video.compressedSize)}
                          {savings > 0 ? ` (-${savings}%)` : ''}
                        </span>
                      )}
                      {video.width > 0 && (
                        <span>{formatResolution(video.width, video.height).split(' ')[0]}</span>
                      )}
                      <span>{formatRelativeDate(video.importDate)}</span>
                    </div>
                  </div>
                </div>

                {tags.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {tags.map((t) => (
                      <span
                        key={t.id}
                        className="rounded-md bg-white/5 px-2 py-0.5 text-[10px] text-[#9aa4b6]"
                      >
                        #{t.name}
                      </span>
                    ))}
                  </div>
                )}

                {/* Bottom Action Strip */}
                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/6 pt-2.5">
                  {canPlay ? (
                    <button
                      type="button"
                      onClick={() => onPlayVideo(video)}
                      className="btn-primary min-h-[36px] px-3 py-1 text-xs"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>{watchPct > 2 && watchPct < 95 ? 'Resume' : 'Watch'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onGoImportFile}
                      className="btn-primary min-h-[36px] px-3 py-1 text-xs"
                    >
                      <span>Import File</span>
                    </button>
                  )}

                  {video.originalFileRef && (
                    <button
                      type="button"
                      onClick={() => onCompressVideo(video)}
                      className="btn-secondary min-h-[36px] px-2.5 py-1 text-xs"
                    >
                      <Cpu className="h-3.5 w-3.5" />
                      <span>Compress</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onEditVideo(video)}
                    className="btn-secondary min-h-[36px] px-2.5 py-1 text-xs"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Edit</span>
                  </button>

                  {canPlay && (
                    <button
                      type="button"
                      onClick={() => void storageManager.exportSingleVideo(video, video.activeVersion)}
                      className="btn-secondary min-h-[36px] px-2.5 py-1 text-xs"
                      aria-label={`Export ${video.title}`}
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleDelete(video)}
                    className="ml-auto flex h-9 w-9 items-center justify-center rounded-xl text-[#6c778c] hover:bg-red-500/10 hover:text-red-400"
                    aria-label={`Delete ${video.title}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
