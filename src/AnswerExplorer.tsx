import { useMemo, useState, type ComponentProps } from 'react';
import { ListFilter, ListTree, Rows3, Search, X } from 'lucide-react';
import type { PublicObservation } from '../server/public-results';
import { AnswerList } from './Answers';
import { answerGroups, answerMatches, outcomeFilters, searchAnswers, type AnswerFilter } from './answer-groups';
import { platformLabel, ProviderIcon } from './provider-ui';
import { Select } from './Select';
import { OutcomeStrip } from './ui/OutcomeStrip';
import { EmptyState } from './ui/Primitives';

type Props = Omit<ComponentProps<typeof AnswerList>, 'observations' | 'summaryAnswers' | 'compact'> & {
  answers: PublicObservation[];
  ids?: string[];
  clearEvidence: () => void;
};

const outcomeTones = {
  all:'green', recommended:'purple', cited:'blue', named:'green',
  presence:'blue', ambiguous:'amber', others:'purple', absent:'amber',
} as const;

export function AnswerExplorer({ answers, ids, clearEvidence, ...context }: Props) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<AnswerFilter>('all');
  const [platform, setPlatform] = useState('');
  const scope = useMemo(() => {
    if (!ids) return answers;
    const allowed = new Set(ids);
    return answers.filter(row => allowed.has(row.id));
  }, [answers, ids]);
  const platforms = useMemo(() => [...answerGroups(scope, 'platform').keys()], [scope]);
  const [compact, setCompact] = useState(scope.length > 40);
  const searched = useMemo(() => searchAnswers(scope, platform, query), [scope, platform, query]);
  const filters = outcomeFilters.map(option => ({
    ...option, tone: outcomeTones[option.value], count: searched.filter(row => answerMatches(row, option.value)).length,
  })).filter(({value, count}) => count || value === status || value === 'all' ||
    (value === 'recommended' && scope.some(row => row.explicitRecommendation !== undefined)) ||
    (value === 'named' && scope.some(row => row.namedInAnswer !== undefined)) ||
    value === 'cited' || value === 'absent');
  const matches = searched.filter(answer => answerMatches(answer, status));
  const reset = () => {
    setQuery('');
    setStatus('all');
    setPlatform('');
    clearEvidence();
  };
  return <>
    <div className="response-toolbar">
      <div className="answer-tools">
        <label className="search">
          <Search size={15} />
          <input aria-label="Search answers" placeholder="Find a question, brand or link" type="text" inputMode="search"
            value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        {platforms.length > 1 && <Select label="Filter answers by platform" value={platform} searchable={false}
          options={[{value:'', label:'All platforms'}, ...platforms.map(value => ({
            value, label: platformLabel(value), icon: <ProviderIcon provider={value} size={16} />,
          }))]} onChange={setPlatform} />}
        <div role="group" aria-label="Answer layout" className="answer-layout">
          <button type="button" aria-pressed={compact} onClick={() => setCompact(true)}><ListTree size={16}/>By question</button>
          <button type="button" aria-pressed={!compact} onClick={() => setCompact(false)}><Rows3 size={15}/>Details</button>
        </div>
      </div>
      <OutcomeStrip label="Filter answers by outcome" options={filters} total={searched.length} value={status} select={setStatus} />
      <Select label="Filter answers by outcome" value={status} searchable={false}
        options={filters.map(o => ({value:o.value,label:o.label+' ('+o.count+')'}))}
        onChange={key => setStatus(key as AnswerFilter)} />
      <span className="visually-hidden" role="status">{matches.length} matching {matches.length === 1 ? 'answer' : 'answers'}</span>
    </div>
    {status === 'others' && <p className="answer-caption">These answers recommend someone else without recommending {context.brand || 'your brand'}.</p>}
    {matches.length ? <AnswerList key={JSON.stringify([platform, query, status, compact])}
      observations={matches} summaryAnswers={searched} compact={compact} {...context} /> :
      <EmptyState title="No matching answers" icon={ListFilter}>
        Try another search or clear your filters.<br />
        <button className="text-button" onClick={reset}>Clear filters <X size={14}/></button>
      </EmptyState>}
  </>;
}
