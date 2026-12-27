import { useEffect, useRef, useState } from 'react';
import { Archive, Save, Trash2, Download, Languages, Users, Tags } from 'lucide-react';
import type { Project } from '../server/contracts';
import { api } from './api';
import { Dialog } from './ui/Dialog';
import { FormFeedback, useFormFeedback } from './FormFeedback';
import { SiteIcon } from './SiteIcon';
import { Section } from './ui/Primitives';
import { LanguageSelect, languageLabel } from './LanguageSelect';
import type { EditState } from './useCloseProtection';

function editableFields(project: Project) {
  const { brand, aliases, locale, competitors, knowledge } = project;
  return { brand, aliases, locale, competitors, knowledge, strictBrandMatching: !!project.strictBrandMatching };
}

export function BrandSettings({ project, refresh, onEditState }: { project: Project; refresh: () => Promise<void>; onEditState: (state: EditState) => void }) {
  const [busy, setBusy] = useState(false), [saved, setSaved] = useState(false);
  const [baseline, setBaseline] = useState<ReturnType<typeof editableFields> | null>(null);
  const dirty = !!baseline;
  const current = editableFields(project);
  const initial = baseline ?? current;
  const edited = () => { setBaseline(initial); setSaved(false); };
  useEffect(() => { onEditState({ dirty, busy }); return () => onEditState({ dirty: false, busy: false }); }, [dirty, busy, onEditState]);
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false), [confirmation, setConfirmation] = useState('');
  const feedback = useFormFeedback();
  const inFlight = useRef(false);
  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); feedback.setError(''); setSaved(false);
    try { await action(); await refresh(); } catch (error) { feedback.setError(error); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <Section className="brand-settings" title="Brand details" description="These saved details guide future checks. Earlier results keep their original settings." action={<div className="brand-domain"><SiteIcon projectId={project.id} domain={project.domain} size={24} /><span>{project.domain}</span></div>}>
    <dl className="brand-snapshot" aria-label="Saved brand profile">
      <div><dt><Tags size={16}/>Names to match</dt><dd>{[project.brand,...project.aliases].join(', ')}</dd></div>
      <div><dt><Languages size={16}/>Language and region</dt><dd>{languageLabel(project.locale)}</dd></div>
      <div><dt><Users size={16}/>Comparison list</dt><dd>
        {project.competitors.slice(0, 4).map(domain => <SiteIcon key={domain} domain={domain} projectId={project.id} size={24}/>)}
        {project.competitors.length ? project.competitors.length + (project.competitors.length === 1 ? ' website' : ' websites') : 'No websites added'}
      </dd></div>
    </dl>
    <form key={JSON.stringify(initial)} className="brand-form" onChange={edited} onSubmit={event => {
      event.preventDefault(); const form = new FormData(event.currentTarget);
      const lines = (name: string) => String(form.get(name) ?? '').split('\n').map(value => value.trim()).filter(Boolean);
      void perform(async () => {
        // A competitor review can finish in another tab while a brand edit is open.
        const input = { brand: form.get('brand'), aliases: lines('aliases'), strictBrandMatching: form.has('strictBrandMatching'), locale: form.get('locale'), competitors: lines('competitors'), knowledge: form.get('knowledge') };
        const changed = (Object.keys(input) as (keyof typeof input)[]).filter(key => JSON.stringify(input[key]) !== JSON.stringify(initial[key]));
        if (changed.some(key => JSON.stringify(current[key]) !== JSON.stringify(initial[key])))
          throw new Error('These details changed elsewhere. Copy your edits, reload the saved details and try again.');
        if (changed.length) await api('/projects/' + project.id, Object.fromEntries(changed.map(key => [key, input[key]])), 'PATCH');
        setBaseline(null); setSaved(true);
      });
    }}>
      <fieldset className="form-fields" disabled={busy}><div className="form-grid">
        <label>Brand name<input name="brand" required maxLength={100} defaultValue={initial.brand} {...feedback.field('brand')} /></label>
        <label>Language and region<LanguageSelect name="locale" label="Language and region" defaultValue={initial.locale} onChange={edited} {...feedback.field('locale')} /><small>The language and region used for your AI checks.</small></label>
        <label>Other names your customers use<textarea name="aliases" rows={3} defaultValue={initial.aliases.join('\n')} placeholder="One brand name per line" {...feedback.field('aliases')} /></label>
        <label>Competitor websites<textarea name="competitors" rows={3} defaultValue={initial.competitors.join('\n')} placeholder="One website per line" {...feedback.field('competitors')} /></label>
      </div>
      <div><label className="checkbox-field"><input type="checkbox" name="strictBrandMatching" aria-describedby="brand-match-help" defaultChecked={initial.strictBrandMatching} />Require context for every name and alias</label>
        <small id="brand-match-help">Choose this if your name also has an everyday meaning. Local checks look for your website or wording that identifies a business. Common English words already use this rule.</small></div>
      <label>What should we know about your business?<textarea name="knowledge" rows={4} maxLength={50000} defaultValue={initial.knowledge} placeholder="Your products, customers, expertise and important facts." {...feedback.field('knowledge')} /></label>
      </fieldset>
      {!deleting && !archiving && <FormFeedback feedback={feedback} />}
      {saved && <p role="status" className="save-notice">Brand details saved.</p>}
      <div className="button-row">
        <button className="primary" disabled={busy || !dirty}><Save size={16} />{busy ? 'Saving...' : 'Save brand details'}</button>
        {dirty && JSON.stringify(initial) !== JSON.stringify(current) && <button type="button" className="secondary" disabled={busy} onClick={() => { setBaseline(null); feedback.setError(""); }}>Reload saved details</button>}
      </div>
    </form>
    <div className="brand-delete-row"><div><h3>Archive this website</h3>
      <p>Hide it for everyone in this workspace and keep all saved work. Restore it later from Add website.</p>
      {dirty && <p>Save your changes before archiving.</p>}</div>
      <button className="secondary" disabled={busy || dirty} onClick={() => { feedback.setError(''); setArchiving(true); }}><Archive size={16} />Archive website</button>
    </div>
    {archiving && <Dialog title={'Archive ' + project.domain + '?'} dismissible={!busy} close={() => setArchiving(false)}>
      <p>Your prompts, checks and drafts stay in this workspace and in future backups. No new checks can run until you restore this website.</p>
      <FormFeedback feedback={feedback} />
      <div className="button-row">
        <button className="secondary" disabled={busy} onClick={() => setArchiving(false)}>Keep active</button>
        <button className="primary" disabled={busy} onClick={() => void perform(async () => {
          await api('/projects/' + project.id + '/archive', {});
          setArchiving(false);
        })}><Archive size={16} />{busy ? 'Archiving…' : 'Confirm archive'}</button>
      </div>
    </Dialog>}
    <div className="brand-delete-row"><div><h3>Remove this brand</h3><p>Delete its prompts, scans, results and drafts for everyone in this workspace. Your other brands and connections stay.</p></div><button className="secondary danger-text" disabled={busy} onClick={() => { feedback.setError(''); setConfirmation(''); setDeleting(true); }}><Trash2 size={16} />Delete brand</button></div>
    {deleting && <Dialog title={'Delete ' + project.brand + '?'} dismissible={!busy} close={() => setDeleting(false)}>
      <p>This permanently removes {project.domain} and its saved work for everyone in this workspace. Your connections and provider accounts stay active.</p>
      {dirty && <p className="small">You have unsaved edits. A backup includes only saved changes.</p>}
      <a className="secondary" href={'/api/projects/' + project.id + '/export'}><Download size={16} />Download a backup first</a>
      <form onSubmit={event => { event.preventDefault(); void perform(async () => { await api('/projects/' + project.id, { confirmation }, 'DELETE'); setBaseline(null); setDeleting(false); }); }}>
        <label>Type {project.domain} to confirm<input autoFocus value={confirmation} onChange={event => setConfirmation(event.target.value)} autoCapitalize="none" spellCheck={false} /></label>
        <FormFeedback feedback={feedback} />
        <div className="button-row"><button type="button" className="secondary" disabled={busy} onClick={() => setDeleting(false)}>Keep brand</button><button className="primary danger-button" disabled={busy || confirmation !== project.domain}><Trash2 size={16} />{busy ? 'Deleting...' : 'Delete permanently'}</button></div>
      </form>
    </Dialog>}
  </Section>;
}
