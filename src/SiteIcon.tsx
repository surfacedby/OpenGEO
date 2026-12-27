import { createContext, useContext, useState } from "react";
import "./site-icon.css";

export const StaticIcons = createContext<ReadonlyMap<string,string>>(new Map());

/** The local backend enforces website scope and the saved icon lookup preference. */
export function SiteIcon({
  projectId,
  domain, label,
  size = 24,
}: {
  projectId?: string;
  domain?: string; label?: string;
  size?: number;
}) {
  const assets = useContext(StaticIcons);
  const src = domain && (projectId
    ? `/api/projects/${encodeURIComponent(projectId)}/site-icon?domain=${encodeURIComponent(domain)}`
    : assets.get(domain));
  return <SiteImage bundled={!projectId && !!src} key={src} src={src} label={label || domain || ''} size={size} />;
}

function SiteImage({ src, label, size, bundled }: { bundled: boolean; src?: string; label: string; size: number }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(bundled);
  return (
    <span
      className="site-icon"
      style={{ width: size, height: size, fontSize: Math.round(size * .49) }}
      aria-hidden="true"
      data-initial={loaded ? undefined : label.replace(/^www\./, '').slice(0, 1).toUpperCase()}
    >
      {src && !failed && (
        <img
          src={src}
          alt=""
          width={size - 6}
          height={size - 6}
          loading={bundled ? "eager" : "lazy"}
          style={{ opacity: loaded ? 1 : 0 }}
          onLoad={() => setLoaded(true)}
          onError={() => {
            setFailed(true);
            setLoaded(false);
          }}
        />
      )}
    </span>
  );
}
