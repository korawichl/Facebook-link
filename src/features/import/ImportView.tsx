import React, { useMemo, useState } from 'react';
import { FileVideo, Link2 } from 'lucide-react';
import type {
  CategoryRecord,
  FolderRecord,
  StorageCapabilities,
  StorageQuotaInfo,
  VideoRecord,
} from '../../types/models';
import { FacebookLinkInbox } from './FacebookLinkInbox';
import { VideoImportPanel } from './VideoImportPanel';

interface ImportViewProps {
  videos: VideoRecord[];
  categories: CategoryRecord[];
  folders: FolderRecord[];
  quota: StorageQuotaInfo | null;
  capabilities: StorageCapabilities | null;
  isOnline: boolean;
  initialSubTab?: 'links' | 'files';
  onRefresh: () => Promise<void>;
  onSelectVideo: (video: VideoRecord) => void;
  onOpenLibrary: () => void;
}

export const ImportView: React.FC<ImportViewProps> = ({
  videos,
  categories,
  folders,
  quota,
  capabilities,
  isOnline,
  initialSubTab = 'links',
  onRefresh,
  onSelectVideo,
  onOpenLibrary,
}) => {
  const [subTab, setSubTab] = useState<'links' | 'files'>(initialSubTab);
  const [targetLink, setTargetLink] = useState<VideoRecord | null>(null);

  React.useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const waitingLinks = useMemo(
    () => videos.filter((v) => v.status === 'link_only' || v.status === 'missing_file'),
    [videos]
  );

  const handleAttachFile = (video: VideoRecord) => {
    setTargetLink(video);
    setSubTab('files');
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white">Import &amp; Link Inbox</h1>
          <p className="text-xs text-[#9aa4b6]">
            Save Private Group URLs and import authorized videos into device storage
          </p>
        </div>
      </div>

      {/* Segmented switcher */}
      <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-white/8 bg-[#161921] p-1.5">
        <button
          type="button"
          onClick={() => setSubTab('links')}
          className={`flex min-h-[42px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition ${
            subTab === 'links'
              ? 'bg-blue-600 text-white'
              : 'text-[#9aa4b6] hover:text-white'
          }`}
        >
          <Link2 className="h-4 w-4" />
          <span>Facebook Links</span>
          {waitingLinks.length > 0 && (
            <span className="rounded-full bg-black/25 px-1.5 py-0.5 text-[11px]">
              {waitingLinks.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setSubTab('files')}
          className={`flex min-h-[42px] items-center justify-center gap-2 rounded-xl text-sm font-semibold transition ${
            subTab === 'files'
              ? 'bg-blue-600 text-white'
              : 'text-[#9aa4b6] hover:text-white'
          }`}
        >
          <FileVideo className="h-4 w-4" />
          <span>Import Video File</span>
        </button>
      </div>

      {subTab === 'links' ? (
        <FacebookLinkInbox
          videos={videos}
          categories={categories}
          folders={folders}
          isOnline={isOnline}
          onRefresh={onRefresh}
          onAttachFileToLink={handleAttachFile}
          onSelectVideo={onSelectVideo}
        />
      ) : (
        <VideoImportPanel
          categories={categories}
          folders={folders}
          waitingLinks={waitingLinks}
          preselectedTargetLink={targetLink}
          quota={quota}
          capabilities={capabilities}
          onClearTargetLink={() => setTargetLink(null)}
          onRefresh={onRefresh}
          onOpenLibrary={onOpenLibrary}
        />
      )}
    </div>
  );
};
