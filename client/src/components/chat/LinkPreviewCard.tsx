import { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { api } from '../../api';

type Fallback = { host: string; title: string; desc: string; href: string };
type Preview = { ok: boolean; title?: string; description?: string; site_name?: string; image?: string };

// One fetch per URL per session, shared by every message that shows it.
const cache = new Map<string, Promise<Preview | null>>();
function loadPreview(url: string): Promise<Preview | null> {
  let p = cache.get(url);
  if (!p) {
    p = api.getLinkPreview(url).catch(() => null);
    cache.set(url, p);
    if (cache.size > 300) cache.delete(cache.keys().next().value as string);
  }
  return p;
}

export default function LinkPreviewCard({ fallback }: { fallback: Fallback }) {
  const [data, setData] = useState<Preview | null>(null);
  const [imgOk, setImgOk] = useState(true);

  useEffect(() => {
    let alive = true;
    setData(null);
    setImgOk(true);
    loadPreview(fallback.href).then((d) => {
      if (alive && d?.ok) setData(d);
    });
    return () => {
      alive = false;
    };
  }, [fallback.href]);

  const title = data?.title || fallback.title;
  const desc = data?.description || (data ? '' : fallback.desc);
  const site = data?.site_name || fallback.host;
  const image = data?.image && imgOk ? data.image : '';

  return (
    <a
      href={fallback.href}
      target="_blank"
      rel="noreferrer noopener"
      data-testid="message-link-preview"
      onClick={(e) => e.stopPropagation()}
      className="mt-2 block rounded-xl bg-white text-[#1F2329] border overflow-hidden shadow-xs hover:border-[#0052FF] transition text-left max-w-[420px]"
      style={{ borderColor: 'rgba(15,23,42,0.1)' }}
    >
      {image && (
        <img
          src={image}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgOk(false)}
          className="w-full max-h-[200px] object-cover bg-[#F5F6F7]"
        />
      )}
      <div className="p-3">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#646A73] mb-1">
          <Globe className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
          <span className="truncate">{site}</span>
        </div>
        <div className="text-xs font-extrabold text-[#1F2329] line-clamp-2">{title}</div>
        {desc && <div className="text-[11px] text-[#646A73] line-clamp-2 mt-0.5">{desc}</div>}
      </div>
    </a>
  );
}
