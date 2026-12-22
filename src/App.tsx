import React, { useCallback, useEffect, useState } from 'react';
import {
  Cpu,
  Download,
  FolderOpen,
  Home,
  Library,
  Settings,
  WifiOff,
} from 'lucide-react';
import { db, getTagsMapForAllVideos, initializeDatabase } from './db/database';
import { CompressView } from './features/compress/CompressView';
import { HomeDashboard } from './features/home/HomeDashboard';
import { ImportView } from './features/import/ImportView';
import { LibraryView } from './features/library/LibraryView';
import { VideoEditModal } from './features/library/VideoEditModal';
import { VideoPlayerModal } from './features/player/VideoPlayerModal';
import { SettingsView } from './features/settings/SettingsView';
import { storageManager } from './storage/storageManager';
import type {
  AppTab,
  CategoryRecord,
  CompressionJobRecord,
  FolderRecord,
  StorageCapabilities,
  StorageQuotaInfo,
  TagRecord,
  VideoRecord,
} from './types/models';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const NAV_ITEMS: ReadonlyArray<{
  id: AppTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'import', label: 'Import', icon: FolderOpen },
  { id: 'library', label: 'Library', icon: Library },
  { id: 'compress', label: 'Compress', icon: Cpu },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [importSubTab, setImportSubTab] = useState<'links' | 'files'>('links');
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  const [videos, setVideos] = useState<VideoRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [tagsByVideoId, setTagsByVideoId] = useState<Record<string, TagRecord[]>>({});
  const [jobs, setJobs] = useState<CompressionJobRecord[]>([]);
  const [quota, setQuota] = useState<StorageQuotaInfo | null>(null);
  const [capabilities, setCapabilities] = useState<StorageCapabilities | null>(null);

  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  // Modals & cross-tab targets
  const [playingVideoId, setPlayingVideoId] = useState<string | null>(null);
  const [editingVideoId, setEditingVideoId] = useState<string | null>(null);
  const [compressTargetId, setCompressTargetId] = useState<string | null>(null);

  const refreshAll = useCallback(async () => {
    const [vids, cats, flds, tagMap, compJobs, caps, q] = await Promise.all([
      db.videos.toArray(),
      db.categories.toArray(),
      db.folders.toArray(),
      getTagsMapForAllVideos(),
      db.compressionJobs.toArray(),
      storageManager.detectCapabilities(),
      storageManager.getQuotaInfo(),
    ]);

    setVideos(vids);
    setCategories(cats);
    setFolders(flds);
    setTagsByVideoId(tagMap);
    setJobs(compJobs);
    setCapabilities(caps);
    setQuota(q);
  }, []);

  useEffect(() => {
    let mounted = true;
    initializeDatabase()
      .then(() => refreshAll())
      .then(() => {
        if (mounted) setReady(true);
      })
      .catch((err) => {
        if (mounted) {
          setBootError(
            err instanceof Error
              ? err.message
              : 'Could not initialize local IndexedDB storage.'
          );
        }
      });

    return () => {
      mounted = false;
    };
  }, [refreshAll]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    const handleInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('beforeinstallprompt', handleInstallPrompt);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt);
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  const playingVideo = playingVideoId
    ? videos.find((v) => v.id === playingVideoId) ?? null
    : null;
  const editingVideo = editingVideoId
    ? videos.find((v) => v.id === editingVideoId) ?? null
    : null;

  if (bootError) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-6">
        <div className="surface-card max-w-md space-y-3 p-6 text-center">
          <h1 className="text-lg font-bold text-white">Local Storage Unavailable</h1>
          <p className="text-xs text-[#9aa4b6]">{bootError}</p>
          <p className="text-xs text-[#6c778c]">
            Ensure IndexedDB is allowed (avoid strict private/incognito modes that block storage)
            and reload the app.
          </p>
        </div>
      </main>
    );
  }

  if (!ready) {
    return (
      <main className="flex min-h-dvh items-center justify-center p-6">
        <div className="text-center">
          <div className="mx-auto h-10 w-10 rounded-2xl border-2 border-blue-500/30 border-t-blue-500 animate-spin" />
          <p className="mt-3 text-sm font-medium text-[#cfd6e4]">
            Initializing Local Storage...
          </p>
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-[#0f1116] text-[#edf1f7]">
      {/* Compact Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-white/8 bg-[#111318]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src={`${import.meta.env.BASE_URL}icons/icon.svg`}
              alt=""
              className="h-8 w-8 shrink-0 rounded-lg"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold tracking-tight text-white">
                FB Video Learning Hub
              </p>
              <p className="truncate text-[10px] text-[#8a94a8]">
                Local-Only PWA · {capabilities?.activeBackend === 'opfs' ? 'OPFS' : 'IDB Fallback'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!isOnline && (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
                <WifiOff className="h-3 w-3" />
                Offline
              </span>
            )}
            {installPrompt && (
              <button
                type="button"
                onClick={() => void handleInstallPwa()}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-500"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Install</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-safe-nav">
        {activeTab === 'home' && (
          <HomeDashboard
            videos={videos}
            categories={categories}
            jobs={jobs}
            quota={quota}
            capabilities={capabilities}
            isOnline={isOnline}
            onPlayVideo={(v) => setPlayingVideoId(v.id)}
            onGoSaveLink={() => {
              setImportSubTab('links');
              setActiveTab('import');
            }}
            onGoImportFile={() => {
              setImportSubTab('files');
              setActiveTab('import');
            }}
            onGoCompress={() => setActiveTab('compress')}
            onGoSettings={() => setActiveTab('settings')}
            onGoLibrary={() => setActiveTab('library')}
          />
        )}

        {activeTab === 'import' && (
          <ImportView
            videos={videos}
            categories={categories}
            folders={folders}
            quota={quota}
            capabilities={capabilities}
            isOnline={isOnline}
            initialSubTab={importSubTab}
            onRefresh={refreshAll}
            onSelectVideo={(v) =>
              v.status === 'ready' ? setPlayingVideoId(v.id) : setEditingVideoId(v.id)
            }
            onOpenLibrary={() => setActiveTab('library')}
          />
        )}

        {activeTab === 'library' && (
          <LibraryView
            videos={videos}
            categories={categories}
            folders={folders}
            tagsByVideoId={tagsByVideoId}
            onRefresh={refreshAll}
            onPlayVideo={(v) => setPlayingVideoId(v.id)}
            onEditVideo={(v) => setEditingVideoId(v.id)}
            onCompressVideo={(v) => {
              setCompressTargetId(v.id);
              setActiveTab('compress');
            }}
            onGoImportFile={() => {
              setImportSubTab('files');
              setActiveTab('import');
            }}
          />
        )}

        {activeTab === 'compress' && (
          <CompressView
            videos={videos}
            jobs={jobs}
            capabilities={capabilities}
            quota={quota}
            preselectedVideoId={compressTargetId}
            onClearPreselectedVideo={() => setCompressTargetId(null)}
            onRefresh={refreshAll}
            onPlayVideo={(v) => setPlayingVideoId(v.id)}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            videos={videos}
            quota={quota}
            capabilities={capabilities}
            isOnline={isOnline}
            canInstallPwa={Boolean(installPrompt)}
            onInstallPwa={handleInstallPwa}
            onRefresh={refreshAll}
          />
        )}
      </main>

      {/* Mobile-First Bottom Navigation (5 Tabs) */}
      <nav
        aria-label="Primary Navigation"
        className="bottom-nav-safe fixed right-0 bottom-0 left-0 z-40 border-t border-white/10 bg-[#13161e]/95 backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-3xl grid-cols-5 px-2 pt-1.5">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-[50px] cursor-pointer flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-[11px] font-medium transition ${
                  active ? 'text-blue-400' : 'text-[#848fa3] hover:text-white'
                }`}
              >
                <Icon className={`h-5 w-5 ${active ? 'text-blue-400' : ''}`} />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Offline Video Player Modal */}
      {playingVideo && (
        <VideoPlayerModal
          video={playingVideo}
          category={categories.find((c) => c.id === playingVideo.categoryId)}
          tags={tagsByVideoId[playingVideo.id] ?? []}
          isOnline={isOnline}
          onClose={() => setPlayingVideoId(null)}
          onEdit={(v) => setEditingVideoId(v.id)}
          onCompress={(v) => {
            setCompressTargetId(v.id);
            setActiveTab('compress');
          }}
          onRefresh={refreshAll}
        />
      )}

      {/* Edit Metadata Modal */}
      {editingVideo && (
        <VideoEditModal
          video={editingVideo}
          categories={categories}
          folders={folders}
          currentTags={tagsByVideoId[editingVideo.id] ?? []}
          onClose={() => setEditingVideoId(null)}
          onSaved={refreshAll}
        />
      )}
    </div>
  );
};

export default App;
