import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { Job, Project } from '../server/contracts';
import type { PublicObservation } from '../server/public-results';
import { brandDomains, brandKey } from './competitor-comparison';
import { SiteIcon } from './SiteIcon';

type Directory = { projectId?: string; own?: string; domains: ReadonlyMap<string,string> };
export const BrandDirectory = createContext<Directory>({domains:new Map()});

export function WorkspaceBrands({ project, answers, jobs, measurementId, children }: {
  project?: Project; answers?: PublicObservation[]; jobs?: Job[]; measurementId?: string; children: ReactNode;
}) {
  const value = useMemo(() => ({
    projectId: project?.id, own:project?.domain,
    domains:brandDomains(answers ?? [],jobs ?? [],measurementId),
  }), [project, answers, jobs, measurementId]);
  return <BrandDirectory.Provider value={value}>{children}</BrandDirectory.Provider>;
}

export function BrandIcon({name,own=false,size=20}: {name:string;own?:boolean;size?:number}) {
  const directory = useContext(BrandDirectory);
  const domain = own ? directory.own : directory.domains.get(brandKey(name));
  return <SiteIcon projectId={directory.projectId} domain={domain} label={name} size={size}/>;
}

export function BrandNames({ names }: {names: string[]}) {
  return <>{names.map((name, index) => <span key={name} className="brand-token">
    <BrandIcon name={name} size={18}/>{name}{index + 1 < names.length && ', '}
  </span>)}</>;
}
