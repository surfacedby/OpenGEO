import type { PublicObservation } from '../server/public-results';
import type { HistoryPoint } from '../server/presentation';
import { sourceCoverage } from '../server/presentation';
import { topicInput } from '../server/contracts';
import { matching, type Measure } from '../src/visibility-model';
import { recommendedAlternatives } from '../src/competitor-comparison';

// Illustrative, deterministic examples only. This module is exclusive to the public tour.
const questions = {
  'Team wikis': ['Where should we keep our company handbook?', 'How can a remote team organize its wiki?', 'Which wiki is easy for new hires?', 'Which tools combine a wiki and tasks?'],
  'Project planning': ['What should we use to plan a launch?', 'Which tool works best for product roadmaps?', 'How can we share a project calendar?', 'Which app supports sprint planning?'],
  'Meeting notes': ['How can I turn meeting notes into tasks?', 'Where can I keep shared meeting notes?', 'Which app works for weekly one-on-ones?', 'What can I use to track decisions?'],
  'Knowledge search': ['How do I search our internal documents?', 'What tools can answer questions about our wiki?', 'How can I search across team projects?', 'How can we organize research notes?'],
  'Personal notes': ['Which app can organize my reading list?', 'What tool can I use for a personal journal?', 'Which app supports linked notes?', 'Which note app stores Markdown files locally?'],
};
const topics = Object.entries(questions).map(([name,prompts], i) => topicInput.parse({
  id: '00000000-0000-4000-8000-00000000000' + i, name, prompts, createdAt:'2026-11-01T12:00:00Z',
}));
export const project = { brand: 'Notion', topics };
const engines = ['chat_gpt','perplexity','gemini','claude','ai_mode','grok','deepseek','meta_ai','google_ai_overview'];
const sources = ['reddit.com','g2.com','zapier.com','youtube.com','capterra.com'];
const peer = ['Confluence','Asana','ClickUp','Coda','Obsidian'];
const recommended = [24,29,25,37,33,41,46,39,42,50,49,59,52,57,55,64];
const competitor = [49,43,48,41,44,37,33,37,32,38,35,31,40,36,38,34];
// Explain what each question is testing without pretending to quote a provider.
const guidance = [
  'Give each policy an owner and a review date so new hires can tell which version to trust.',
  'Keep decisions alongside project pages. A teammate in another time zone should be able to catch up without asking for a link.',
  'Start with a short first-week checklist and link to the team directory and setup guide.',
  'Link tasks to their project brief so everyone can see why each one matters.',
  'Put milestones, owners and launch blockers in one shared view.',
  'Group requests by customer problem and show which quarter each change is planned for.',
  'Create a calendar from due dates and give stakeholders a view that hides internal notes.',
  'Group work by sprint and compare the estimated effort with the team’s capacity.',
  'Before the meeting ends, assign an owner and due date to each action item.',
  'Use one page per meeting and a shared index so colleagues can find earlier decisions.',
  'Keep a private running agenda and carry unfinished actions into the next conversation.',
  'Record who decided, when and why. Link the decision to the original discussion.',
  'Try a search for a policy using a phrase that does not appear in its title.',
  'Check whether the answer points to the exact policy and respects who can read it.',
  'Use consistent project names and check whether results include completed projects.',
  'Group interviews by research question and link each takeaway back to its notes.',
  'Save the original link, a short takeaway and a reading status.',
  'Create a dated entry for each day and keep the journal separate from shared notes.',
  'Link each note to related ideas so you can follow connections in both directions.',
  'Keep the vault on your device and open a note in a plain text editor to check portability.',
];

function check(target: number, day: number) {
  const at = new Date(Date.UTC(2026,10,16 + day * 2,12)).toISOString();
  const rows: PublicObservation[] = topics.flatMap(({prompts}, t) => prompts.flatMap((prompt,q) =>
    engines.map((platform,e) => {
      const question = t * prompts.length + q;
      const i = question * engines.length + e;
      const gap = i >= 171 || (t === 1 && q === 3);
      const score = (i * 37 + day * 17 + e * 5 + q * 11 + t * e * 7) % 100 + (e - 4) * 4 + [ -12,4,-6,3,9 ][t];
      const pick = !gap && score < target;
      const named = !gap && (pick || score < target + 15);
      const cited = !gap && (i * 41 + day * 23) % 100 < target * .48 + (day % 4) * 3;
      const otherChoices: string[] = [];
      if (!gap && (i * 19 + day * 11) % 100 < competitor[day]) otherChoices.push('ClickUp');
      if ((!pick && !otherChoices.length) || (i * 31 + day) % 100 < 36) {
        if (!otherChoices.includes(peer[t])) otherChoices.push(peer[t]);
      }
      const choices = pick ? [project.brand, ...otherChoices] : otherChoices;
      const urls = [sources[(i * 7 + day) % 5]];
      if (i % 3 === 1) urls.push(sources[0]);
      if (i % 7 === 1) urls.push(sources[1]);
      if (i % 11 === 1) urls.push(sources[2]);
      if (cited) urls.push('notion.com');
      return {
        id: day + '-' + i, projectId: "tour", jobId: at, platform, provider: 'console' as const,
        locale:'en-US', observedAt: at, prompt, costUsd: null, otherChoices, explicitRecommendation:pick,
        namedInAnswer:named, mentioned:named || cited, cited,
        answer: 'Try ' + choices.join(' or ') + '. ' + guidance[question] + (named && !pick ? ' The same workflow is often discussed in comparisons with Notion.' : ''),
        citations: [...new Set(urls)].map(domain => ({url: 'https://' + domain + '/'})),
      };
    })));
  const rate = (metric: Measure) => matching(rows,metric).length * 100 / rows.length;
  const point: HistoryPoint = {
    jobId:at, at, collected:rows.length, requested:rows.length, missing:0,
    mentionRate:rate('mentionRate'), namedRate:rate('namedRate'), recommendationRate:rate('recommendationRate'), citationRate:rate('citationRate'),
    otherChoices:recommendedAlternatives(rows).map(({name,ids}) => ({name,answers:ids.length}))
      .sort((a,b) => b.answers - a.answers || a.name.localeCompare(b.name)),
  };
  return {rows,point};
}
export const checks = recommended.map(check);
export const current = checks[checks.length-1];
export const presentation = { history:checks.map(c => c.point), domains:sourceCoverage(current.rows).domains };
