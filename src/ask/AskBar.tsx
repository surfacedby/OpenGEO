import { Loading } from '../ui/Loading';
import { type RefObject } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, RefreshCw, Search, SlidersHorizontal } from 'lucide-react';
import { Dialog } from '../ui/Dialog';
import { ProviderIcon } from '../provider-ui';
import { usd } from '../format';
import type { AskController } from './useAsk';
import './ask.css';

const engineCount = (count: number) => count + (count === 1 ? ' engine' : ' engines');
const creditCount = (count: number) => count + (count === 1 ? ' credit' : ' credits');

function estimateDuration(seconds: number) {
  const wholeMinutes = seconds % 60 === 0;
  return new Intl.NumberFormat(undefined, { style: 'unit', unit: wholeMinutes ? 'minute' : 'second', unitDisplay: 'long' })
    .format(wholeMinutes ? seconds / 60 : seconds);
}

/** Paid choices always return to the visible approval drawer before a header submission can spend. */
export function AskBar({ ask, settingsButton }: { ask: AskController; settingsButton: RefObject<HTMLButtonElement> }) {
  const count = ask.choice.length;
  const settings = <button ref={settingsButton} type="button" className={'ask-settings-button' + (ask.open ? ' open' : '')} aria-expanded={ask.open} aria-controls="ask-settings"
    aria-label={'Ask settings' + (ask.catalog ? ': ' + engineCount(count) : '')} onClick={() => ask.setOpen(!ask.open)}>
    <SlidersHorizontal size={15} /><span>{ask.catalog ? engineCount(count) : 'Engines'}</span>{ask.open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
  </button>;
  return <form role="search" className="ask-bar" onSubmit={event => { event.preventDefault(); if (ask.paid.length) ask.setOpen(true); else void ask.submit(); }}>
    <Search size={16} />
    <label htmlFor="ask-question" className="visually-hidden">Ask every engine</label>
    <input id="ask-question" disabled={ask.busy} value={ask.question} onFocus={() => void ask.ensureCatalog()} onChange={event => ask.setQuestion(event.target.value)} placeholder="Ask any question" maxLength={500} autoComplete="off" />
    {settings}
    <button type="submit" className="ask-submit" disabled={ask.busy || ask.refreshingPrices}>Ask</button>
  </form>;
}

/** Opens a search-only button on narrow screens, where the question is typed in ask settings. */
export function AskMobileTrigger({ ask }: { ask: AskController }) {
  return <button type="button" className="icon-button ask-mobile-trigger" aria-label="Ask every engine" aria-expanded={ask.open} aria-controls="ask-settings" onClick={() => ask.setOpen(!ask.open)}><Search size={18} /></button>;
}

/** Engine selection uses the same modal isolation and keyboard behavior as the rest of the app. */
export function AskDrawer({ ask, brand, domain, locale }: {
  ask: AskController; brand: string; domain: string; locale: string;
}) {
  const close = () => ask.setOpen(false);
  const language = (() => { try { return new Intl.DisplayNames(undefined, { type: 'language' }).of(locale) ?? locale; } catch { return locale; } })();
  const available = ask.catalog?.engines.filter(engine => engine.available) ?? [];
  const missing = ask.catalog?.engines.filter(engine => !engine.available) ?? [];
  const consoleEstimateValidity = ask.catalog?.consoleEstimateValiditySeconds;
  const priceUnavailable = ask.paid.length > 0 && ask.totalUsd === null && !ask.estimating && ask.question.trim().length >= 3;
  const unavailableGroups = [...new Map(missing.map(engine => [engine.provider + '|' + engine.reason, missing.filter(row => row.provider === engine.provider && row.reason === engine.reason)])).values()];
  const providerName = (provider: string) => ({ chatgpt: 'ChatGPT', console: 'SurfacedBy', dataforseo: 'DataForSEO', deepseek: 'DeepSeek' } as Record<string, string>)[provider] ?? provider;
  const priceText = (id: string) => {
    const engine = ask.catalog!.engines.find(row => row.id === id)!;
    if (engine.price === 'free') return 'Uses your ChatGPT plan';
    const value = ask.priceOf(id);
    if (value !== null && ask.menuPrices.includes(id)) return 'Up to ' + usd(value) + ' per answer';
    if (value === null && engine.estimateUsd !== undefined &&
        (ask.question.trim().length < 3 || !ask.choice.includes(id))) {
      const price = usd(engine.estimateUsd);
      if (engine.publishedCredits !== undefined) return 'Up to ' + creditCount(engine.publishedCredits) + ' (' + price + ') per answer';
      return (engine.provider === 'console' ? 'Up to ' : 'est. ') + price + ' per answer';
    }
    return value === null ? (ask.estimating ? 'Checking price...' : 'Estimate unavailable') : (engine.price === 'metered' ? 'Up to ' : 'est. ') + usd(value);
  };
  const askLabel = ask.choice.length ? 'Ask ' + engineCount(ask.choice.length) : 'Ask';
  return <Dialog title="Ask a question" close={close} variant="drawer" dismissible={!ask.busy}>
    <section id="ask-settings" className="ask-drawer" aria-label="Ask settings" aria-busy={ask.busy}>
      <form onSubmit={event => { event.preventDefault(); void ask.submit(); }}>
        <div className="ask-drawer-heading">
          <p>Compare one answer from each engine. Check whether it mentions <strong>{brand}</strong> or cites {domain}.</p>
          <span>Answer language: {language}. Your tracked visibility results stay separate.</span>
        </div>
        <label className="ask-question-field">
          <span>Question</span>
          <textarea aria-invalid={ask.invalidQuestion} autoFocus disabled={ask.busy} rows={3} maxLength={500} value={ask.question} placeholder="What would your customer ask?"
            onChange={event => ask.setQuestion(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void ask.submit(); } }} />
        </label>
        {ask.invalidQuestion && <p role="alert" className="inline-error">Type a question of at least 3 characters.</p>}
        {ask.needsReview ? <div className="ask-over-limit" role="alert">
          <AlertTriangle size={18} />
          <div><strong>A connection or price changed</strong>
            <span>Choose your engines again before checking prices or sending this question.</span>
            <div className="button-row">
              <button className="secondary" type="button" disabled={ask.busy} onClick={ask.reviewConnections}>Review engines</button>
            </div>
          </div>
        </div> : <>
        <fieldset className="ask-engines" disabled={ask.busy || ask.refreshingPrices}>
          <legend>Engines</legend>
          {consoleEstimateValidity !== undefined &&
            <p className="ask-muted">SurfacedBy estimates are free and valid for {estimateDuration(consoleEstimateValidity)}. Unused reserved credits are returned.</p>}
          {!ask.catalog && !ask.catalogError && <Loading label="Checking your connections" shape="field"/>}
          {ask.catalog?.availabilityNote && <p className="ask-muted" role="status">{ask.catalog.availabilityNote}</p>}
          <div className="ask-engine-grid">
            {available.map(engine => {
              const on = ask.choice.includes(engine.id);
              return <label key={engine.id} className={'ask-engine' + (on ? ' selected' : '')}>
                <input type="checkbox" checked={on} onChange={() => ask.toggle(engine.id)} />
                <ProviderIcon provider={engine.platform} size={18} />
                <span><strong>{engine.label}</strong><small>{engine.detail}</small><b>{priceText(engine.id)}</b></span>
              </label>;
            })}
            {unavailableGroups.map(group => <div key={group[0].provider + group[0].reason} className="ask-engine unavailable">
              <ProviderIcon provider={group[0].provider} size={18} />
              <span><strong>{group.length > 1 ? providerName(group[0].provider) + ': ' + group.map(row => row.label).join(', ') : group[0].label}</strong>
                <small>{group[0].detail}</small><b>{group[0].reason}</b></span>
            </div>)}
          </div>
        </fieldset>
        {ask.catalogError && <p role="alert" className="inline-error">{ask.catalogError}</p>}
        {(ask.catalogError || ask.catalog?.consoleConnected || priceUnavailable || ask.refreshingPrices) && <div className="button-row">
          <button type="button" className="text-button" disabled={ask.busy || ask.refreshingPrices} onClick={() => void ask.refreshPrices()}>
            <RefreshCw size={15} />{ask.refreshingPrices ? 'Refreshing engines and prices...' : ask.catalogError ? 'Retry loading engines' : 'Refresh engines and prices'}
          </button>
        </div>}
        {ask.paid.length > 0 && ask.priced && ask.fit.overLimit && <div className="ask-over-limit" role="alert">
          <AlertTriangle size={18} />
            <div><strong>The selected engines exceed your spending limit</strong>
            <span>Your limit covers all selected engines together. Nothing has run and nothing was charged.</span>
            <div className="button-row">
              {ask.fit.suggestedLimitUsd !== null && <button type="button" className="secondary" onClick={() => ask.setLimit(String(ask.fit.suggestedLimitUsd))}>Raise limit to {usd(ask.fit.suggestedLimitUsd)}</button>}
              {ask.freeChoice.length > 0 && <button type="button" className="secondary" disabled={ask.busy} onClick={() => void ask.submit(ask.freeChoice)}>Use ChatGPT plan only</button>}
            </div>
          </div>
        </div>}
        {ask.error && <p className="inline-error" role="alert">{ask.error}</p>}
        <div className="ask-drawer-footer">
          {ask.paid.length > 0 && <label className="ask-limit">Spending limit
            <span><span aria-hidden="true">$</span><input disabled={ask.busy} inputMode="decimal" value={ask.limit} onChange={event => ask.setLimit(event.target.value)} aria-describedby="ask-estimate" /></span>
          </label>}
          <span id="ask-estimate" className="ask-estimate" role="status">{ask.quoteNotice ?? (ask.paid.length
            ? <>{ask.totalUsd === null ? (ask.estimating ? 'Checking prices…' : ask.question.trim().length < 3 ? 'Enter a question to see your estimate.' : 'Refresh prices or choose another engine.') : <>Estimated <strong>{usd(ask.totalUsd)}</strong> total. Your limit covers all selected engines.</>} {ask.paid.some(engine => engine.provider === 'dataforseo') && <>DataForSEO uses your saved estimate; its actual charge may differ.</>}</>
            : ask.choice.length ? <>Uses your ChatGPT plan. Your plan limits apply.</> : available.length ? 'Choose an engine to ask your question.' : ask.catalog && 'Connect a provider in App settings to ask a question.')}
            {ask.menuPrices.length > 0 && <> SurfacedBy confirms its published prices after registering this website.</>}
            {ask.paid.some(engine => engine.provider === 'deepseek') && <> DeepSeek includes an allowance for web searches. Recorded costs are estimated from its reported usage.</>}
            {ask.estimateExpiresAt && <> Quote expires at {new Date(ask.estimateExpiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Refreshed automatically.</>}
          </span>
          <button type="submit" className="primary" disabled={ask.busy || ask.refreshingPrices || !!ask.catalogError || !ask.choice.length || (ask.paid.length > 0 && (!ask.priced || ask.fit.overLimit))}><Search size={15} />{ask.busy ? 'Starting...' : askLabel}</button>
        </div>
        </>}
      </form>
    </section>
  </Dialog>;
}
