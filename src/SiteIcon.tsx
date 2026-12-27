import { useState } from "react";
import "./site-icon.css";

/** The local backend enforces website scope and the saved icon lookup preference. */
export function SiteIcon({
  projectId,
  domain,
  size = 24,
}: {
  projectId?: string;
  domain: string;
  size?: number;
}) {
  return <SiteImage key={projectId + ':' + domain} projectId={projectId} domain={domain} size={size} />;
}

function SiteImage({ projectId, domain, size }: { projectId?: string; domain: string; size: number }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <span
      className="site-icon"
      style={{ width: size, height: size, fontSize: Math.round(size * .49) }}
      aria-hidden="true"
      data-initial={loaded ? undefined : domain.replace(/^www\./, '').slice(0, 1).toUpperCase()}
    >
      {projectId && !failed && (
        <img
          src={`/api/projects/${encodeURIComponent(projectId)}/site-icon?domain=${encodeURIComponent(domain)}`}
          alt=""
          width={size - 6}
          height={size - 6}
          loading="lazy"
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
