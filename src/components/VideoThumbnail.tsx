import React, { useEffect, useState } from 'react';
import { Film, Link2 } from 'lucide-react';
import { storageManager } from '../storage/storageManager';
import type { StoredFileRef, VideoStatus } from '../types/models';

interface VideoThumbnailProps {
  thumbnailRef: StoredFileRef | null;
  status: VideoStatus;
  title: string;
  durationLabel?: string;
  className?: string;
}

export const VideoThumbnail: React.FC<VideoThumbnailProps> = ({
  thumbnailRef,
  status,
  title,
  durationLabel,
  className = '',
}) => {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!thumbnailRef) {
      setSrc(null);
      return;
    }

    storageManager.createObjectUrl(thumbnailRef).then((url) => {
      if (!active) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      createdUrl = url;
      setSrc(url);
    });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [thumbnailRef]);

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-xl bg-[#11151f] ${className}`}
    >
      {src ? (
        <img
          src={src}
          alt={title}
          className="h-full w-full object-cover"
          loading="lazy"
        />
      ) : status === 'link_only' ? (
        <div className="flex flex-col items-center gap-1 text-amber-400/80">
          <Link2 className="h-5 w-5" />
          <span className="text-[10px] font-medium">Link Only</span>
        </div>
      ) : (
        <Film className="h-6 w-6 text-[#4d5970]" />
      )}

      {durationLabel && status === 'ready' && (
        <span className="absolute right-1.5 bottom-1.5 rounded bg-black/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">
          {durationLabel}
        </span>
      )}
    </div>
  );
};
