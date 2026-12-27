import { useId, type ReactNode } from 'react';
import {
  BookOpen, CalendarClock, ChartNoAxesCombined, CheckCheck, ClipboardList, FileCheck2,
  FilePenLine, FileSearch, Globe, Link, ListChecks, MessageCircleQuestion, MessagesSquare,
  MousePointerClick, Network, Quote, Radar, ScanSearch, Search, Target, Users, type LucideIcon,
} from 'lucide-react';
import './guide.css';

type Step = [LucideIcon, string];
const paths = {
  pages: [[Globe,'Website'],[ScanSearch,'Check pages'],[ListChecks,'Review fixes']],
  visibility: [[MessageCircleQuestion,'Questions'],[MessagesSquare,'Answers'],[ChartNoAxesCombined,'Visibility']],
  prompts: [[Search,'Find ideas'],[ClipboardList,'Pick prompts'],[Target,'Track results']],
  sources: [[Quote,'AI answer'],[Link,'Citation'],[Globe,'Source page']],
  answers: [[MessagesSquare,'Ask'],[Quote,'Read answers'],[Link,'Check sources']],
  compare: [[Users,'Competitors'],[Radar,'AI mentions'],[ChartNoAxesCombined,'Compare']],
  ask: [[MessageCircleQuestion,'One question'],[Network,'Engines'],[MessagesSquare,'Answers']],
  actions: [[Quote,'AI answers'],[FileSearch,'Find gaps'],[FileCheck2,'Plan changes']],
  write: [[BookOpen,'Research'],[FilePenLine,'Write'],[CheckCheck,'Review']],
  schedule: [[Globe,'Website'],[MousePointerClick,'Task'],[CalendarClock,'Timing']],
  reports: [[ClipboardList,'Prompts'],[ChartNoAxesCombined,'Results'],[FileCheck2,'Report']],
} satisfies Record<string,[Step,Step,Step]>;

/** An illustration explains the workflow before the first result. It never depicts invented data. */
export function Guide({ path, title, children, action }: {
  path: keyof typeof paths; title: string; children: ReactNode; action?: ReactNode;
}) {
  const id = useId();
  return <div className="guide">
    <div className="guide-body">
      <div className="guide-copy"><h3>{title}</h3><p>{children}</p>{action}</div>
      <div className="guide-steps">
        <svg viewBox="0 0 360 132" aria-hidden="true" fill="none">
          <defs><linearGradient id={id}>
            <stop stopColor="var(--primary)"/><stop offset=".55" stopColor="var(--teal)"/><stop offset="1" stopColor="var(--violet)"/>
          </linearGradient></defs>
          <g stroke={'url(#' + id + ')'}>
            {Array.from({length:11}, (_, i) => <path key={i} opacity={i === 5 ? .7 : .18}
              d={`M 0 ${26+i*8} C 28 ${20+i*9} 35 74 60 74 S 125 ${11+i*9} 180 48 S 257 ${31+i*8} 300 74 S 342 ${103-i*8} 360 ${110-i*8}`}/>)}
          </g>
        </svg>
        <ol>{paths[path].map(([Icon,label]) => <li key={label}><span><Icon aria-hidden="true" size={23}/></span>{label}</li>)}</ol>
      </div>
    </div>
  </div>;
}
