import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Sparkles,
  Square,
  Wand2,
} from 'lucide-react';
import { useOutreach } from '../context/OutreachContext';
import { LeadDiscoverySource } from '../services/aiService';
import { CompanyLogoTile } from './ConsoleUi';

export function FindLeadsView({ onBack }: { onBack: () => void }) {
  const {
    contacts,
    activeLeadJob,
    discoverAndAddLeads,
    startHighVolumeLeadDiscovery,
    cancelHighVolumeLeadDiscovery,
    generateOffersForContacts,
    pushToast,
  } = useOutreach();

  const [query, setQuery] = useState('B2B SaaS');
  const [location, setLocation] = useState('Austin, TX');
  const [industry, setIndustry] = useState('Software');
  const [limit, setLimit] = useState<number>(15);
  const [source, setSource] = useState<LeadDiscoverySource>('auto');
  const [offerPitch, setOfferPitch] = useState('');
  const [searching, setSearching] = useState(false);
  const [whyInspectId, setWhyInspectId] = useState<string | null>(null);
  const [rewritingOffers, setRewritingOffers] = useState(false);

  const isStreaming = activeLeadJob?.status === 'running';

  const handleRunSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim() && !industry.trim() && !location.trim()) return;
    setSearching(true);
    try {
      if (limit > 25) {
        await startHighVolumeLeadDiscovery({
          query: query.trim(),
          industry: industry.trim(),
          location: location.trim(),
          limit,
          source,
          generateOffers: Boolean(offerPitch.trim()),
          offerContext: offerPitch.trim() || undefined,
        });
        pushToast({
          tone: 'info',
          title: 'Background discovery started',
          message: `Scanning free sources for up to ${limit} verified leads.`,
        });
      } else {
        const res = await discoverAndAddLeads({
          query: query.trim(),
          industry: industry.trim(),
          location: location.trim(),
          limit,
          source,
        });
        pushToast({
          tone: res.addedCount > 0 ? 'success' : 'warning',
          title:
            res.addedCount > 0
              ? `Added ${res.addedCount} verified leads`
              : 'Added 0 verified leads',
          message:
            res.addedCount > 0
              ? `Scanned ${res.companiesScanned} companies via ${res.sourcesQueried.join(', ')}.`
              : `Scanned ${res.companiesScanned} companies (${res.sourcesQueried.join(', ')}). Try broadening the query/city or choosing 50 leads for full Overpass scan.`,
        });
      }
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Discovery failed',
        message: err instanceof Error ? err.message : 'Unable to discover leads.',
      });
    } finally {
      setSearching(false);
    }
  };

  const recentDiscovered = contacts.slice(0, 60);

  const handleGenerateOpeners = async () => {
    if (!offerPitch.trim()) {
      pushToast({
        tone: 'warning',
        title: 'Add a short offer note first',
        message: 'Describe what you help buyers achieve so Dmail can tailor openers.',
      });
      return;
    }
    setRewritingOffers(true);
    try {
      const targetIds = recentDiscovered.slice(0, 20).map((c) => c.id);
      const res = await generateOffersForContacts(targetIds, offerPitch.trim());
      pushToast({
        tone: 'success',
        title: `Generated ${res.updatedCount} custom openers`,
        message: 'Saved {offer} and {offer_subject} on each lead.',
      });
    } catch (err: unknown) {
      pushToast({
        tone: 'error',
        title: 'Hook generation failed',
        message: err instanceof Error ? err.message : 'Unable to generate custom openers.',
      });
    } finally {
      setRewritingOffers(false);
    }
  };

  const runSearchRef = useRef(handleRunSearch);
  runSearchRef.current = handleRunSearch;
  const generateOpenersRef = useRef(handleGenerateOpeners);
  generateOpenersRef.current = handleGenerateOpeners;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === 'Enter' && !searching && !isStreaming) {
        e.preventDefault();
        void runSearchRef.current();
      } else if ((e.key === 'j' || e.key === 'J') && offerPitch.trim() && !rewritingOffers) {
        e.preventDefault();
        void generateOpenersRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isStreaming, offerPitch, rewritingOffers, searching]);

  return (
    <div className="space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-[#23262b]">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#17191d] hover:bg-[#1d2026] border border-[#23262b] text-xs text-[#e8e9eb] self-start sm:self-auto whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Audience
          </button>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#e8e9eb]">
              Find leads with Dmail
            </h1>
            <p className="mono text-[11px] text-[#5b6068] mt-0.5">
              Parallel free sources: OpenStreetMap · GitHub Orgs · Wikidata · Show HN · Website scan · MX/SPF check
            </p>
          </div>
        </div>
      </header>

      {/* Command Prompt Card */}
      <form
        onSubmit={handleRunSearch}
        className="rounded-xl bg-[#121316] border border-[#23262b] p-4 sm:p-5 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block mono text-[10px] uppercase tracking-wider text-[#5b6068] mb-1">
              Target query
            </label>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. logistics, dental clinic, developer tools"
              className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] focus:border-[#c6f432] focus:outline-none text-xs text-[#e8e9eb]"
            />
          </div>
          <div>
            <label className="block mono text-[10px] uppercase tracking-wider text-[#5b6068] mb-1">
              Location (loc)
            </label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Austin, TX or London"
              className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] focus:border-[#c6f432] focus:outline-none text-xs text-[#e8e9eb]"
            />
          </div>
          <div>
            <label className="block mono text-[10px] uppercase tracking-wider text-[#5b6068] mb-1">
              Industry (type)
            </label>
            <input
              type="text"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              placeholder="Software, Agency, Healthcare"
              className="w-full px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] focus:border-[#c6f432] focus:outline-none text-xs text-[#e8e9eb]"
            />
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-3 border-t border-[#23262b]">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              className="w-full sm:w-auto min-w-0 px-2.5 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
            >
              <option value={15}>15 leads (instant)</option>
              <option value={50}>50 leads (stream)</option>
              <option value={250}>250 leads (bulk)</option>
              <option value={1000}>1,000 leads (bulk)</option>
            </select>

            <select
              value={source}
              onChange={(e) => setSource(e.target.value as LeadDiscoverySource)}
              className="w-full sm:w-auto min-w-0 px-2.5 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb]"
            >
              <option value="auto">All free sources (auto)</option>
              <option value="overpass_bulk">OpenStreetMap Overpass</option>
              <option value="nominatim_osm">OpenStreetMap Nominatim</option>
              <option value="github_orgs">GitHub Organizations</option>
            </select>

            <input
              type="text"
              value={offerPitch}
              onChange={(e) => setOfferPitch(e.target.value)}
              placeholder="Optional: your offer for custom AI hooks"
              className="w-full sm:w-64 px-3 py-2 rounded-lg bg-[#0b0c0e] border border-[#23262b] text-xs text-[#e8e9eb] placeholder-[#5b6068]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {offerPitch.trim() && (
              <button
                type="button"
                disabled={rewritingOffers}
                onClick={() => void handleGenerateOpeners()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#17191d] border border-[#2c2f35] text-xs text-[#e8e9eb] whitespace-nowrap"
              >
                {rewritingOffers ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#c6f432]" /> : <Wand2 className="w-3.5 h-3.5 text-[#c6f432]" />}
                Draft hooks <span className="kbd hidden sm:inline-flex">⌘J</span>
              </button>
            )}

            {isStreaming ? (
              <button
                type="button"
                onClick={() => void cancelHighVolumeLeadDiscovery()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#f16b6b]/20 border border-[#f16b6b]/40 text-xs font-medium text-[#f16b6b] whitespace-nowrap"
              >
                <Square className="w-3 h-3" />
                Stop ({activeLeadJob.totalFound}/{activeLeadJob.targetLimit})
              </button>
            ) : (
              <button
                type="submit"
                disabled={searching}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#c6f432] hover:brightness-105 text-[#0b0c0e] text-xs font-semibold disabled:opacity-50 whitespace-nowrap"
              >
                {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                Find leads
                <span className="hidden sm:inline-flex px-1 py-0.5 rounded bg-[#0b0c0e]/15 mono text-[10px]">⌘↵</span>
              </button>
            )}
          </div>
        </div>

        {(isStreaming || activeLeadJob) && (
          <div className="flex items-center justify-between pt-2 border-t border-[#23262b] mono text-[11px] text-[#8a8f98]">
            <span className="inline-flex items-center gap-2">
              {isStreaming ? (
                <span className="pulse" />
              ) : activeLeadJob?.status === 'failed' ? (
                <AlertCircle className="w-3.5 h-3.5 text-[#f16b6b] shrink-0" />
              ) : activeLeadJob?.status === 'cancelled' ? (
                <Square className="w-3 h-3 text-[#f2b33d] shrink-0" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#c6f432] shrink-0" />
              )}
              {isStreaming
                ? `Streaming verified leads (${activeLeadJob?.totalFound} found · ${activeLeadJob?.companiesScanned} scanned) — keeps running if you leave`
                : activeLeadJob?.status === 'failed'
                  ? `Discovery failed (${activeLeadJob.totalFound} verified saved): ${activeLeadJob.error || 'Provider error'}`
                  : activeLeadJob?.status === 'cancelled'
                    ? `Stopped early: ${activeLeadJob.totalFound} verified saved from ${activeLeadJob.sourcesQueried.join(', ')}`
                    : `Completed: ${activeLeadJob?.totalFound} verified from ${activeLeadJob?.sourcesQueried.join(', ')}`}
            </span>
          </div>
        )}
      </form>

      {/* Discovered Leads Table with "Why they fit" */}
      <div className="rounded-xl bg-[#121316] border border-[#23262b] divide-y divide-[#23262b] overflow-hidden">
        {recentDiscovered.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#8a8f98]">
            Run a search above to discover live businesses with public websites &amp; MX-verified emails.
          </div>
        ) : (
          recentDiscovered.map((c) => {
            const inspect = whyInspectId === c.id;
            return (
              <div key={c.id} className="px-4 py-3.5 space-y-2.5 hover:bg-[#17191d]/60">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <CompanyLogoTile company={c.company} website={c.website} email={c.email} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-xs font-semibold text-[#e8e9eb] truncate">
                          {c.company}
                        </span>
                        <span className="text-[11px] text-[#5b6068] truncate">{c.location}</span>
                      </div>
                      <div className="mono text-[11px] text-[#8a8f98] truncate">
                        {c.email} ·{' '}
                        <span className={c.validationStatus === 'valid' ? 'text-[#c6f432]' : 'text-[#f2b33d]'}>
                          {c.validationStatus || 'verified'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {c.offer && (
                      <span className="mono text-[10px] text-[#c6f432]">
                        Hook ready
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setWhyInspectId(inspect ? null : c.id)}
                      className="px-2.5 py-1.5 rounded bg-[#17191d] border border-[#23262b] text-[11px] text-[#e8e9eb] hover:border-[#c6f432]/40 whitespace-nowrap"
                    >
                      {inspect ? 'Hide why' : 'Why they fit'}
                    </button>
                  </div>
                </div>

                {inspect && (
                  <div className="sm:ml-10 rounded-lg bg-[#0b0c0e] border border-[#23262b] p-3 text-xs space-y-1">
                    <div className="text-[#e8e9eb] leading-relaxed">{c.why_fit || c.custom_1 || 'Verified domain & public contact match.'}</div>
                    {c.offer && (
                      <div className="text-[11px] text-[#c6f432]">
                        Suggested hook: {c.offer}
                      </div>
                    )}
                    <div className="mono text-[10px] text-[#5b6068]">
                      Source: {c.lead_source} · MX: {c.mxProvider || 'Public mail'}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
