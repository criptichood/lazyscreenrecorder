import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Film } from "lucide-react";
import { lsrframeUrl } from "../platform";

const thumbnailCache = new Map<string, Promise<string | null>>();

export function getVideoThumbnailUrl(
  path: string,
  timeSecs = 0.4,
): Promise<string | null> {
  const key = `${path}:${timeSecs}`;
  let request = thumbnailCache.get(key);
  if (!request) {
    request = invoke<string>("get_video_thumbnail", { path, timeSecs })
      .then((id) => (id ? lsrframeUrl(`/thumb/${id}`) : null))
      .catch(() => null);
    thumbnailCache.set(key, request);
  }
  return request;
}

export function useVideoThumbnail(path?: string | null, timeSecs = 0.4): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    if (!path) return;
    void getVideoThumbnailUrl(path, timeSecs).then((next) => {
      if (!cancelled) setUrl(next);
    });
    return () => {
      cancelled = true;
    };
  }, [path, timeSecs]);

  return url;
}

export function VideoThumbnail({
  path,
  className = "",
  alt = "",
}: {
  path: string;
  className?: string;
  alt?: string;
}) {
  const url = useVideoThumbnail(path);
  if (!url) {
    return (
      <span className={`lsr-thumb-fallback ${className}`} aria-hidden="true">
        <Film className="h-4 w-4" />
      </span>
    );
  }
  return <img src={url} alt={alt} className={className} draggable={false} />;
}
