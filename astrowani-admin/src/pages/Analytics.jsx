import { useEffect, useState, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from 'recharts';
import client from '../api/client';
import AnalyticsExclusionsCard from '../components/AnalyticsExclusionsCard';
import CustomerJourney from '../components/CustomerJourney';

const APP_TABS = [
  { key: 'customer', label: 'Customer App' },
  { key: 'vendor', label: 'Vendor App' },
];

const AUTH_FUNNEL_TYPES = [
  { key: 'signup', label: 'Signup' },
  { key: 'login', label: 'Login' },
];

const DATE_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This Week' },
  { key: 'month', label: 'This Month' },
];

// Local calendar date as YYYY-MM-DD — NOT d.toISOString().slice(0,10), which shifts to
// UTC first and can land on the wrong day depending on the admin's timezone (e.g. IST
// midnight is still the previous day in UTC).
// ISO timestamp -> the "YYYY-MM-DDTHH:mm" local value a datetime-local input needs.
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function toLocalISODate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computePresetRange(preset) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (preset === 'today') return { from: toLocalISODate(today), to: toLocalISODate(today) };
  if (preset === 'yesterday') {
    const y = new Date(today); y.setDate(y.getDate() - 1);
    return { from: toLocalISODate(y), to: toLocalISODate(y) };
  }
  if (preset === 'month') {
    const from = new Date(today); from.setDate(from.getDate() - 29);
    return { from: toLocalISODate(from), to: toLocalISODate(today) };
  }
  // week (default)
  const from = new Date(today); from.setDate(from.getDate() - 6);
  return { from: toLocalISODate(from), to: toLocalISODate(today) };
}

// 'free_service_card' -> 'Free Service Card'
function formatSectionLabel(section) {
  if (!section) return '(unknown)';
  return section.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function formatDateLabel(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

// One shared control for every date-dependent card on the page — quick presets plus a
// fully custom From/To range, instead of each card having its own separate selector.
function DateRangeControl({ preset, from, to, onPreset, onCustom }) {
  return (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="row-between" style={{ flexWrap: 'wrap', gap: 12 }}>
        <div className="btn-group">
          {DATE_PRESETS.map((p) => (
            <button
              key={p.key}
              className={`btn sm ${preset === p.key ? '' : 'ghost'}`}
              onClick={() => onPreset(p.key)}
            >{p.label}</button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="muted" style={{ fontSize: 13 }}>Custom:</span>
          <input
            type="date" value={from} max={to}
            onChange={(e) => onCustom(e.target.value, to)}
            style={{ padding: '6px 8px', width: 150 }}
          />
          <span className="muted">to</span>
          <input
            type="date" value={to} min={from} max={toLocalISODate(new Date())}
            onChange={(e) => onCustom(from, e.target.value)}
            style={{ padding: '6px 8px', width: 150 }}
          />
        </div>
      </div>
      <p className="muted" style={{ margin: '10px 0 0', fontSize: 13 }}>
        Showing <b>{formatDateLabel(from)} – {formatDateLabel(to)}</b> — every card below
        (except Retention, which is a rolling 30-day cohort window by its nature)
        reflects this range.
      </p>
    </div>
  );
}

// PostHog's /trend rows come back as [{ day, app, views }, ...] — pivot into one row per
// day with a column per app so recharts can plot both as separate lines.
function pivotTrend(points) {
  const byDay = new Map();
  for (const p of points) {
    if (!byDay.has(p.day)) byDay.set(p.day, { day: p.day, customer: 0, vendor: 0 });
    byDay.get(p.day)[p.app === 'vendor' ? 'vendor' : 'customer'] = p.views;
  }
  return Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
}

// One stage of a simple two-stage funnel — a labeled bar whose fill width is the
// conversion rate relative to the first stage's count.
function FunnelRow({ label, count, total, color }) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="row-between" style={{ marginBottom: 4 }}>
        <span>{label}</span>
        <span className="muted">{count} {total > 0 ? `(${pct}%)` : ''}</span>
      </div>
      <div style={{ background: 'var(--border)', borderRadius: 6, height: 10, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: 6 }} />
      </div>
    </div>
  );
}

// A multi-stage funnel drawn as boxes connected by ↓ arrows, each arrow labeled with the
// drop-off from the stage above it — not just names, the actual shape of where people
// leave. `pctOfFirst` under each box is conversion relative to the very first stage
// (usually "viewed the screen at all"), so both "where's the biggest single leak" (the
// arrow labels) and "what fraction ever gets there" (the box labels) are visible at once.
function StepFunnel({ stages, baseLabel = 'viewed' }) {
  const first = stages[0]?.count || 0;
  return (
    <div>
      {stages.map((s, i) => {
        const prev = i > 0 ? stages[i - 1].count : null;
        const pctOfFirst = first > 0 ? Math.round((s.count / first) * 100) : 0;
        const dropFromPrev = prev !== null && prev > 0 ? Math.round(((prev - s.count) / prev) * 100) : null;
        return (
          <div key={s.key}>
            {i > 0 && (
              <div style={{ textAlign: 'center', margin: '2px 0 2px 22px' }}>
                <span style={{ color: dropFromPrev > 0 ? 'var(--red)' : 'var(--green)', fontSize: 12, fontWeight: 600 }}>
                  ↓ {dropFromPrev !== null ? (dropFromPrev > 0 ? `${dropFromPrev}% dropped off here` : 'no drop-off') : ''}
                </span>
              </div>
            )}
            <div
              style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                padding: '10px 14px', borderRadius: 8, background: '#fafbfc',
                border: '1px solid var(--border)', borderLeft: '4px solid var(--maroon)',
              }}
            >
              <span>{s.label}</span>
              <span>
                <b>{s.count}</b>{' '}
                <span className="muted" style={{ fontSize: 12 }}>({pctOfFirst}% of {baseLabel})</span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Same shape the Metro Campaign panel renders (components/MetroCampaignPanel.jsx) —
// {event, label, step, drop, total, people} — grouped into its step sections. Kept as
// its own small component here rather than imported, since the Metro panel's version is
// wired to that page's own switch/config UI around it.
const REVEAL_STEP_TITLES = {
  reveal: 'First screen after install — the gift box',
  bubble: 'The gift bubble in the corner (after pressing ✕)',
};
function GiftRevealTable({ events }) {
  const steps = ['reveal', 'bubble'].filter((step) => events.some((e) => e.step === step));
  if (!steps.length) return <p className="muted" style={{ margin: 0 }}>No gift-reveal activity in this range.</p>;
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr style={{ borderBottom: '1px solid var(--border)' }}>
            <th style={{ textAlign: 'left', padding: '7px 10px', fontSize: 11.5 }}>What happened</th>
            <th style={{ textAlign: 'right', padding: '7px 10px', fontSize: 11.5 }}>People</th>
            <th style={{ textAlign: 'right', padding: '7px 10px', fontSize: 11.5 }}>Times</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step) => (
            <tr key={step}>
              <td colSpan={3} style={{ padding: 0 }}>
                <div className="muted" style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.4, padding: '12px 10px 4px', textTransform: 'uppercase' }}>
                  {REVEAL_STEP_TITLES[step]}
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <tbody>
                    {events.filter((e) => e.step === step).map((e) => (
                      <tr key={e.event}>
                        <td style={{ padding: '7px 10px', fontSize: 12.5 }}>
                          <span style={{ color: e.drop ? '#A33' : 'inherit' }}>{e.drop ? '↘ ' : ''}{e.label}</span>
                          <div className="muted" style={{ fontSize: 10.5, marginTop: 1 }}>{e.event}</div>
                        </td>
                        <td style={{ padding: '7px 10px', textAlign: 'right', fontWeight: 700 }}>{e.people}</td>
                        <td style={{ padding: '7px 10px', textAlign: 'right' }}>{e.total}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Analytics() {
  const [summary, setSummary] = useState(null);
  const [trend, setTrend] = useState([]);
  const [topScreens, setTopScreens] = useState([]);
  const [funnel, setFunnel] = useState(null);
  const [remediesFunnel, setRemediesFunnel] = useState(null);
  const [homeInteractions, setHomeInteractions] = useState([]);
  const [homeFlow, setHomeFlow] = useState(null);
  const [authFunnel, setAuthFunnel] = useState(null);
  const [authFunnelType, setAuthFunnelType] = useState('signup');
  const [signupConsult, setSignupConsult] = useState(null);
  const [journey, setJourney] = useState(null);
  const [giftReveal, setGiftReveal] = useState(null);
  const [freeCallFunnel, setFreeCallFunnel] = useState(null);
  const [freeChatFunnel, setFreeChatFunnel] = useState(null);
  const [forcedUpdate, setForcedUpdate] = useState(null);
  const [servicesEngagement, setServicesEngagement] = useState(null);
  const [walletFunnel, setWalletFunnel] = useState(null);

  // Shared date range for every card on the page (except D1/D7 Retention, a rolling
  // cohort window that doesn't fit a simple from/to filter).
  const [datePreset, setDatePreset] = useState('week');
  const [dateRange, setDateRange] = useState(() => computePresetRange('week'));
  const applyPreset = (preset) => { setDatePreset(preset); setDateRange(computePresetRange(preset)); };
  const applyCustom = (from, to) => { setDatePreset('custom'); setDateRange({ from, to }); };
  const [revenue, setRevenue] = useState(null);
  const [sessionVolume, setSessionVolume] = useState(null);
  const [revenueByType, setRevenueByType] = useState(null);
  const [paymentFunnel, setPaymentFunnel] = useState(null);
  const [customerSplit, setCustomerSplit] = useState(null);
  const [retention, setRetention] = useState(null);
  const [requestOutcomes, setRequestOutcomes] = useState(null);
  const [astroPerf, setAstroPerf] = useState([]);
  const [authFailures, setAuthFailures] = useState(null);
  const [blockedAttempts, setBlockedAttempts] = useState(null);
  const [appHealth, setAppHealth] = useState(null);
  const [appHealthNotConfigured, setAppHealthNotConfigured] = useState(false);
  const [appTab, setAppTab] = useState('customer');
  const [loading, setLoading] = useState(true);
  const [notConfigured, setNotConfigured] = useState(false);
  const [error, setError] = useState('');

  // Analytics environment ('test' | 'production') — every event either app captures is
  // tagged with this at launch, and every PostHog-backed query above filters to
  // 'production' only. Pre-launch testing with friends/family astrologers is tagged
  // 'test' by default, so it never shows up here — flip this to 'production' when you
  // actually go live. Switching it doesn't touch or delete any already-captured data;
  // it just changes what gets tagged on *new* events from that point on, and the
  // dashboard's own filtering does the rest.
  const [analyticsEnv, setAnalyticsEnv] = useState('test');
  const [envBusy, setEnvBusy] = useState(false);
  const [envLoaded, setEnvLoaded] = useState(false);

  // "Count analytics from" — every card ignores anything before this moment
  // (app_settings.analytics_since, applied server-side by src/analyticsSince.js).
  // Nothing is deleted; it only hides pre-launch test data from the numbers.
  const [analyticsSince, setAnalyticsSince] = useState('');
  const [sinceInput, setSinceInput] = useState('');
  const [sinceBusy, setSinceBusy] = useState(false);

  // Session replay — controlled entirely from here. Both RN apps read these two
  // app_settings keys directly (public-read table) at launch; toggling here changes
  // behavior on the *next* app launch/session, same eventual-consistency model as the
  // banner rotation interval on the Banners page.
  const [replayEnabled, setReplayEnabled] = useState(false);
  const [replaySampleRate, setReplaySampleRate] = useState('0.1');
  const [replayBusy, setReplayBusy] = useState(false);
  const [replayLoaded, setReplayLoaded] = useState(false);
  // The WEBSITE has its own switch and rate (owner, 2026-12-16), read through
  // GET /api/web/replay-config, so each product can be recorded on its own.
  const [webReplayEnabled, setWebReplayEnabled] = useState(false);
  const [webReplaySampleRate, setWebReplaySampleRate] = useState('0.1');

  const loadSettings = useCallback(async () => {
    try {
      const { data } = await client.get('/api/admin/settings');
      const s = data.settings || {};
      setReplayEnabled(s.session_replay_enabled === 'true');
      setReplaySampleRate(s.session_replay_sample_rate ?? '0.1');
      setWebReplayEnabled(s.web_session_replay_enabled === 'true');
      setWebReplaySampleRate(s.web_session_replay_sample_rate ?? '0.1');
      setAnalyticsEnv(s.analytics_environment === 'production' ? 'production' : 'test');
      setAnalyticsSince(s.analytics_since || '');
      setSinceInput(toLocalInput(s.analytics_since));
    } catch (e) {
      console.error('load settings failed (run app_settings_schema.sql):', e.message);
    } finally {
      setReplayLoaded(true);
      setEnvLoaded(true);
    }
  }, []);

  // product: 'apps' (both mobile apps share one switch, read by the apps at launch) or
  // 'website'. The two never touch each other's keys.
  const saveReplaySettings = async (nextEnabled, nextSampleRate, product = 'apps') => {
    const rate = Math.max(0, Math.min(1, Number(nextSampleRate)));
    const prefix = product === 'website' ? 'web_session_replay' : 'session_replay';
    setReplayBusy(true);
    try {
      await Promise.all([
        client.patch('/api/admin/settings', { key: `${prefix}_enabled`, value: nextEnabled ? 'true' : 'false' }),
        client.patch('/api/admin/settings', { key: `${prefix}_sample_rate`, value: rate }),
      ]);
      if (product === 'website') {
        setWebReplayEnabled(nextEnabled);
        setWebReplaySampleRate(String(rate));
      } else {
        setReplayEnabled(nextEnabled);
        setReplaySampleRate(String(rate));
      }
    } catch (e) {
      alert(e.response?.data?.message || e.message);
    } finally {
      setReplayBusy(false);
    }
  };

  const saveAnalyticsEnv = async (next) => {
    setEnvBusy(true);
    try {
      await client.patch('/api/admin/settings', { key: 'analytics_environment', value: next });
      setAnalyticsEnv(next);
    } catch (e) {
      alert(e.response?.data?.message || e.message);
    } finally {
      setEnvBusy(false);
    }
  };

  const saveAnalyticsSince = async (iso) => {
    setSinceBusy(true);
    try {
      await client.patch('/api/admin/settings', { key: 'analytics_since', value: iso });
      setAnalyticsSince(iso);
      setSinceInput(toLocalInput(iso));
      // Changing where analytics starts changes every number on the page, so put
      // every section back to its Show button rather than refetching them all.
      resetSections();
    } catch (e) {
      alert(e.response?.data?.message || e.message);
    } finally {
      setSinceBusy(false);
    }
  };

  useEffect(() => { loadSettings(); }, [loadSettings]);

  // The three cards below (auth funnel, signup->consultation, first journey) each fetch
  // on their own rather than inside load(), so one failing never blanks the page. The
  // cost was that a slow or failed refetch left the PREVIOUS range's numbers on screen
  // under the new dates — on 2026-09-20 this card showed a week of signups (154) beneath
  // a "20 Sept - 20 Sept" header while the day's real figure was 54, which reads as a
  // data problem rather than a stale card.
  //
  // Every one of those endpoints now echoes the range it was computed for, so a response
  // that no longer matches the selection is dropped instead of rendered. The ref (not the
  // closed-over value) is what makes this work for an out-of-order response: the callback
  // closes over the range it ASKED for, while this always holds the range on screen now.
  const currentRangeRef = useRef(dateRange);
  currentRangeRef.current = dateRange;
  const isStaleResponse = (data) => {
    const r = data?.range;
    if (!r || !r.from) return false; // an older backend that does not echo: render it
    const cur = currentRangeRef.current;
    return r.from !== cur.from || r.to !== cur.to;
  };

  // Every request below used to share ONE Promise.all with only 4 of ~20 calls
  // individually guarded — so a single endpoint hiccuping (a slow query, a transient
  // 500) rejected the whole batch, the catch block ran, and EVERY card on the page
  // blanked out under one generic "Network Error" banner even though the other ~19
  // requests had already succeeded. Every card below already renders fine off a null
  // value (optional chaining throughout), so the fix is to let each request fail on
  // its own: the page now shows real data for everything that loaded, and names
  // exactly which cards did not — instead of throwing away 19 good answers because of
  // 1 bad one.
  const safeGet = async (url, params) => {
    try {
      const { data } = await client.get(url, { params });
      return { data, ok: true };
    } catch (e) {
      return { data: null, ok: false, status: e.response?.status, message: e.response?.data?.message || e.message };
    }
  };

  /* ── NOTHING LOADS UNTIL IT IS ASKED FOR (owner, 2026-10-10) ───────────────
   *
   * This page used to fire 26 requests the moment it opened, and all 26 again on
   * every date change — most of them HogQL queries against PostHog. That is what
   * made it slow and flaky: one page view queued twenty-odd analytical queries
   * nobody had asked for, and a handful would time out and show as failures.
   *
   * Now the page opens having fetched NOTHING. Every section below is a Gate with
   * its own Show button, and pressing it fetches that one section for the dates
   * currently selected. Pick the range first, then show only what you want to read.
   *
   * WHAT IS SHOWN IS ALWAYS REAL. A section renders only its own server response —
   * there is no placeholder, sample or carried-over data anywhere on this page. If a
   * request fails the section says so and offers Retry; if the range genuinely has
   * no activity the section says that instead. Changing the dates RESETS every
   * section back to its button rather than silently refetching, so a number can
   * never sit under a date range it was not computed for.
   */
  const SECTIONS = {
    overview: { label: 'Overview totals', get: (d) => [
      ['summary', '/api/admin/analytics/summary', { ...d, app: appTab }],
      ['revenue', '/api/admin/analytics/revenue', d],
      ['sessionVolume', '/api/admin/analytics/session-volume', d],
    ] },
    appHealth: { label: 'App Health', get: () => [['appHealth', '/api/admin/analytics/app-health', { days: 7 }]] },
    retention: { label: 'Retention', get: () => [['retention', '/api/admin/analytics/retention', { days: 30 }]] },
    revenue: { label: 'Daily Revenue', get: (d) => [
      ['revenue', '/api/admin/analytics/revenue', d],
      // The per-type split (chat/call/video) is a SECOND endpoint. Fetching only
      // the first left this card showing a confident Rs.0 for each type sitting
      // directly under a real total of Rs.1,712 — a wrong number, not a missing one.
      ['revenueByType', '/api/admin/analytics/revenue-by-type', d],
    ] },
    paymentFunnel: { label: 'Payment Funnel', get: (d) => [['paymentFunnel', '/api/admin/analytics/payment-funnel', d]] },
    customerSplit: { label: 'New vs. Returning', get: (d) => [['customerSplit', '/api/admin/analytics/customer-revenue-split', d]] },
    sessionVolume: { label: 'Session Volume', get: (d) => [['sessionVolume', '/api/admin/analytics/session-volume', d]] },
    trend: { label: 'Daily Screen Views', get: (d) => [['trend', '/api/admin/analytics/trend', d]] },
    authFunnel: { label: 'New Customer Funnel', get: (d) => [
      ['authFunnel', '/api/admin/analytics/auth-funnel', { ...d, type: authFunnelType }],
      // The 'why did they fail' table underneath the funnel reads authFailures.
      ['authFailures', '/api/admin/analytics/auth-failures', d],
    ] },
    onboardingJourney: { label: 'First Journey', get: (d) => [['onboardingJourney', '/api/admin/analytics/onboarding-journey', d]] },
    giftReveal: { label: 'Gift Box Reveal', get: (d) => [['giftReveal', '/api/admin/analytics/gift-reveal', d]] },
    signupToConsult: { label: 'Signup to First Consultation', get: (d) => [['signupToConsult', '/api/admin/analytics/signup-to-consult', d]] },
    freeCall: { label: 'Free Call Funnel', get: (d) => [['freeCall', '/api/admin/analytics/free-call-funnel', d]] },
    freeChat: { label: 'Free Chat Funnel', get: (d) => [['freeChat', '/api/admin/analytics/free-chat-funnel', d]] },
    forcedUpdate: { label: 'Forced Update', get: (d) => [['forcedUpdate', '/api/admin/analytics/forced-update', d]] },
    funnel: { label: 'Call & Chat Funnel', get: (d) => [['funnel', '/api/admin/analytics/funnel', d]] },
    requestOutcomes: { label: 'Request Outcomes', get: (d) => [['requestOutcomes', '/api/admin/analytics/request-outcomes', d]] },
    blockedAttempts: { label: 'Blocked Attempts', get: (d) => [
      ['blockedAttempts', '/api/admin/analytics/blocked-attempts', d],
      ['authFailures', '/api/admin/analytics/auth-failures', d],
    ] },
    astroPerf: { label: 'Astrologer Performance', get: (d) => [['astroPerf', '/api/admin/analytics/astrologer-performance', { ...d, limit: 50 }]] },
    remediesFunnel: { label: 'Remedies Funnel', get: (d) => [['remediesFunnel', '/api/admin/analytics/remedies-funnel', d]] },
    wallet: { label: 'Wallet Funnel', get: (d) => [['wallet', '/api/admin/analytics/wallet-funnel', d]] },
    services: { label: 'Services Engagement', get: (d) => [['services', '/api/admin/analytics/services-engagement', d]] },
    home: { label: 'Home Screen', get: (d) => [
      ['homeInteractions', '/api/admin/analytics/home-interactions', d],
      ['homeFlow', '/api/admin/analytics/home-flow', d],
    ] },
    topScreens: { label: 'Top Screens', get: (d) => [['topScreens', '/api/admin/analytics/top-screens', { ...d, app: appTab }]] },
  };

  // Where each response goes. Separate from SECTIONS so one section can fill several
  // cards' state (Home needs two endpoints) without the registry repeating itself.
  const SETTERS = {
    summary: setSummary,
    trend: (d) => setTrend(pivotTrend(d?.points || [])),
    topScreens: (d) => setTopScreens(d?.screens || []),
    funnel: setFunnel,
    remediesFunnel: setRemediesFunnel,
    revenue: setRevenue,
    sessionVolume: setSessionVolume,
    retention: setRetention,
    revenueByType: setRevenueByType,
    paymentFunnel: setPaymentFunnel,
    customerSplit: setCustomerSplit,
    homeInteractions: (d) => setHomeInteractions(d?.sections || []),
    homeFlow: setHomeFlow,
    requestOutcomes: setRequestOutcomes,
    astroPerf: (d) => setAstroPerf(d?.astrologers || []),
    authFailures: setAuthFailures,
    blockedAttempts: setBlockedAttempts,
    freeCall: setFreeCallFunnel,
    services: setServicesEngagement,
    wallet: setWalletFunnel,
    freeChat: setFreeChatFunnel,
    forcedUpdate: setForcedUpdate,
    appHealth: setAppHealth,
    authFunnel: setAuthFunnel,
    onboardingJourney: setJourney,
    giftReveal: setGiftReveal,
    signupToConsult: setSignupConsult,
  };

  // idle -> loading -> done | error, per section. Nothing is 'done' on arrival.
  const [sectionState, setSectionState] = useState({});

  const showSection = useCallback(async (key) => {
    const def = SECTIONS[key];
    if (!def) return;
    setSectionState((p) => ({ ...p, [key]: { status: 'loading' } }));
    const dateParams = { from: dateRange.from, to: dateRange.to };
    const calls = def.get(dateParams);
    const results = await Promise.all(calls.map(async ([stateKey, url, params]) => {
      try {
        const { data } = await client.get(url, { params });
        return { stateKey, data, ok: true };
      } catch (e) {
        return {
          stateKey,
          ok: false,
          status: e.response?.status,
          message: e.response?.data?.message || e.message,
        };
      }
    }));
    const failed = results.filter((r) => !r.ok);
    results.filter((r) => r.ok).forEach((r) => {
      const set = SETTERS[r.stateKey];
      if (set) set(r.data);
    });
    // PostHog not configured at all is its own full-page explainer, not a card error.
    if (failed.some((f) => f.status === 503) && key === 'overview') {
      setNotConfigured(true);
      return;
    }
    setSectionState((p) => ({
      ...p,
      [key]: failed.length
        ? { status: 'error', message: failed.map((f) => f.message).join('; ') }
        : { status: 'done', loadedAt: Date.now(), range: `${dateRange.from} → ${dateRange.to}` },
    }));
  }, [dateRange, appTab, authFunnelType]);

  // Dates (or the app tab) changed: put every section back to its button and throw the
  // old numbers away. Deliberately NOT a refetch — the whole point of this page is that
  // it only ever queries what was asked for — and deliberately not "leave them on
  // screen", because a figure sitting under a range it was not computed for is the one
  // thing worse than no figure at all.
  const resetSections = useCallback(() => {
    setSectionState({});
    setSummary(null); setTrend([]); setTopScreens([]); setFunnel(null);
    setRemediesFunnel(null); setRevenue(null); setSessionVolume(null);
    setRevenueByType(null); setPaymentFunnel(null); setCustomerSplit(null);
    setHomeInteractions([]); setHomeFlow(null); setRequestOutcomes(null);
    setAstroPerf([]); setAuthFailures(null); setBlockedAttempts(null);
    setFreeCallFunnel(null); setServicesEngagement(null); setWalletFunnel(null);
    setFreeChatFunnel(null); setForcedUpdate(null); setAuthFunnel(null);
    setJourney(null); setGiftReveal(null); setSignupConsult(null);
    setError('');
  }, []);

  useEffect(() => { resetSections(); }, [dateRange, appTab, resetSections]);

  /** One section: its Show button, or its contents once they have been fetched. */
  const Gate = ({ k, title, children }) => {
    const st = sectionState[k] || { status: 'idle' };
    if (st.status === 'done') {
      return (
        <div style={{ position: 'relative' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18, marginBottom: -10 }}>
            <button
              className="btn sm secondary"
              onClick={() => showSection(k)}
              title={`Showing ${st.range}`}
            >
              ↻ Reload
            </button>
          </div>
          {children}
        </div>
      );
    }
    return (
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>{title}</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
              {st.status === 'error'
                ? `Could not load: ${st.message}`
                : `Not loaded. Press Show to fetch this for ${dateRange.from} → ${dateRange.to}.`}
            </p>
          </div>
          <button
            className="btn"
            onClick={() => showSection(k)}
            disabled={st.status === 'loading'}
          >
            {st.status === 'loading' ? 'Loading…' : st.status === 'error' ? 'Retry' : 'Show'}
          </button>
        </div>
      </div>
    );
  };


  // The four loaders that used to live here (auth funnel, signup->consultation, first
  // journey, app health) each had their OWN useEffect firing on mount, and the main
  // load() ran on a 60-SECOND setInterval on top of that — so the page re-ran twenty-odd
  // PostHog queries every minute it was left open, whether or not anybody was reading it.
  // All of it is gone: every one of those is now an ordinary section in SECTIONS above,
  // fetched once, when its Show button is pressed. There is no polling on this page.

  const envCard = (
    <div className="card" style={{ marginBottom: 18, borderLeft: `4px solid ${analyticsEnv === 'production' ? 'var(--maroon)' : 'var(--amber)'}` }}>
      <div className="row-between">
        <div>
          <h3 style={{ margin: 0 }}>Analytics Environment</h3>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            {analyticsEnv === 'production'
              ? 'Live — every dashboard number below reflects real users only.'
              : 'Test mode — screens/events from testers are tagged ‘test’ and excluded from every chart below. Nothing here is real traffic yet.'}
          </p>
        </div>
        <button
          className="btn"
          disabled={!envLoaded || envBusy}
          onClick={() => {
            const next = analyticsEnv === 'production' ? 'test' : 'production';
            if (next === 'production' && !window.confirm('Switch to production? All new screen views/events will start counting toward real numbers.')) return;
            saveAnalyticsEnv(next);
          }}
        >
          {envBusy ? 'Saving…' : analyticsEnv === 'production' ? 'Switch to Test' : 'Go Live (Switch to Production)'}
        </button>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginTop: 14 }}>
        <div className="field" style={{ margin: 0, minWidth: 230 }}>
          <label>Count analytics from</label>
          <input type="datetime-local" value={sinceInput} onChange={(e) => setSinceInput(e.target.value)} />
        </div>
        <button
          className="btn secondary"
          disabled={sinceBusy || !sinceInput}
          onClick={() => saveAnalyticsSince(new Date(sinceInput).toISOString())}
        >
          {sinceBusy ? 'Saving…' : 'Save date'}
        </button>
        <button
          className="btn secondary"
          disabled={sinceBusy}
          onClick={() => {
            if (!window.confirm('Start counting from right now? Everything before this moment will be left out of every card on this page (nothing is deleted).')) return;
            saveAnalyticsSince(new Date().toISOString());
          }}
        >
          Start from now
        </button>
        <span className="muted" style={{ alignSelf: 'center' }}>
          {analyticsSince
            ? `Every card below counts only data from ${new Date(analyticsSince).toLocaleString('en-IN')}. Older test data is hidden, not deleted.`
            : 'No start date set — cards include all data, including testing.'}
        </span>
      </div>
    </div>
  );

  const replayRow = (product, title, sub, enabled, rate, setRate) => (
    <div style={{ borderTop: '1px solid var(--border, #eee)', paddingTop: 12, marginTop: 12 }}>
      <div className="row-between">
        <div>
          <strong>{title}</strong>
          <div className="muted" style={{ fontSize: 13 }}>{sub}</div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={enabled}
            disabled={!replayLoaded || replayBusy}
            onChange={(e) => saveReplaySettings(e.target.checked, rate, product)}
          />
          {enabled ? 'On' : 'Off'}
        </label>
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', marginTop: 10 }}>
        <div className="field" style={{ margin: 0, minWidth: 220 }}>
          <label>Sample rate (0–1, e.g. 0.1 = record 10% of sessions)</label>
          <input type="number" min="0" max="1" step="0.05" value={rate} onChange={(e) => setRate(e.target.value)} />
        </div>
        <button className="btn" disabled={replayBusy} onClick={() => saveReplaySettings(enabled, rate, product)}>
          {replayBusy ? 'Saving…' : 'Save sample rate'}
        </button>
      </div>
    </div>
  );

  const replayCard = (
    <div className="card" style={{ marginBottom: 18 }}>
      <div className="row-between">
        <h3 style={{ margin: 0 }}>Session Replay</h3>
        <a className="btn" href="https://us.posthog.com/replay/home" target="_blank" rel="noreferrer">Watch replays in PostHog</a>
      </div>
      <p className="muted" style={{ margin: '8px 0 0' }}>
        Each product is switched on separately. In PostHog, filter replays by the event property
        <code> app</code>: <code>website</code>, <code>customer</code> (customer app) or <code>vendor</code> (astrologer app).
        Free tier caps at 5,000 recordings a month across all of them, so keep the rates low unless you are investigating something.
      </p>
      {replayRow('apps', 'Mobile apps (customer + astrologer)', 'Applies from the next app launch. The Razorpay sheet is never recorded.',
        replayEnabled, replaySampleRate, setReplaySampleRate)}
      {replayRow('website', 'Website (astrowani.com)', 'Applies to new visits within a minute. Everything on our pages is recorded; card and PIN entry happen inside Razorpay and are never recorded.',
        webReplayEnabled, webReplaySampleRate, setWebReplaySampleRate)}
    </div>
  );

  if (notConfigured) {
    return (
      <div>
        <h1 className="page-title">Analytics</h1>
        {envCard}
        {replayCard}
        <div className="card">
          <p style={{ margin: 0 }}>
            Product analytics isn't configured yet. Once the PostHog project exists, set
            <code> POSTHOG_HOST</code>, <code>POSTHOG_PROJECT_ID</code>, and
            <code> POSTHOG_PERSONAL_API_KEY</code> in the backend's environment — this page will
            start showing real data automatically, no redeploy of this dashboard needed.
          </p>
        </div>
      </div>
    );
  }

  const appLabel = appTab === 'vendor' ? 'vendor' : 'customer';
  // DAU/WAU/MAU are fixed 1/7/30-day windows and are NOT affected by the date range
  // control — labelled explicitly, because they used to be computed inside the
  // range-filtered query and silently showed the range's number instead.
  const cards = [
    { label: `Screen Views (${appLabel})`, value: summary?.views },
    { label: `Unique Users (${appLabel})`, value: summary?.uniques },
    { label: 'DAU · last 1d', value: summary?.dau },
    { label: 'WAU · last 7d', value: summary?.wau },
    { label: 'MAU · last 30d', value: summary?.mau },
    { label: 'Revenue', value: revenue ? `₹${revenue.total.toLocaleString('en-IN')}` : undefined },
    { label: 'Sessions', value: sessionVolume?.totalSessions },
    { label: 'Session Minutes', value: sessionVolume?.totalMinutes },
  ];

  // Any paged analytics query that hit its backstop — say so rather than showing a
  // number that quietly under-reports.
  const truncatedCards = [
    revenue?.truncated && 'Revenue',
    sessionVolume?.truncated && 'Sessions',
    revenueByType?.truncated && 'Revenue by type',
    paymentFunnel?.truncated && 'Payment funnel',
    customerSplit?.truncated && 'New vs returning',
  ].filter(Boolean);

  return (
    <div>
      <div className="row-between" style={{ marginBottom: 18 }}>
        <h1 className="page-title" style={{ margin: 0 }}>Analytics</h1>
        <button className="btn secondary" onClick={resetSections} title="Clears every loaded section. Nothing is re-fetched until you press Show again.">Clear all</button>
      </div>
      {error && <div className="error-text">{error}</div>}

      <DateRangeControl
        preset={datePreset}
        from={dateRange.from}
        to={dateRange.to}
        onPreset={applyPreset}
        onCustom={applyCustom}
      />

      {envCard}
      <AnalyticsExclusionsCard onChanged={resetSections} />
      {replayCard}

      <div className="stat-grid">
        {cards.map((c) => (
          <div className="stat" key={c.label}>
            <div className="label">{c.label}</div>
            <div className="value">{loading ? '…' : (c.value ?? 0)}</div>
          </div>
        ))}
      </div>

      {sessionVolume?.implausibleSessions > 0 && (
        <div className="card" style={{ marginTop: 18, borderLeft: '4px solid var(--amber)' }}>
          <b>{sessionVolume.implausibleSessions} session{sessionVolume.implausibleSessions === 1 ? '' : 's'} excluded from Session Minutes.</b>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            {sessionVolume.implausibleSessions === 1 ? 'It claims' : 'They claim'} a duration longer than{' '}
            {Math.round(sessionVolume.maxPlausibleMinutes / 60)} hours
            ({sessionVolume.implausibleMinutes.toLocaleString('en-IN')} minutes in total), which means the
            session was never properly closed and its <code>ended_at</code> was stamped much later —
            not real talk time. Still counted under Sessions. Worth cleaning up in the database:
            these are rows where <code>is_active</code> was left true with no <code>next_billing_at</code>.
          </p>
        </div>
      )}

      {truncatedCards.length > 0 && (
        <div className="card" style={{ marginTop: 18, borderLeft: '4px solid var(--red)' }}>
          <b>Some totals are incomplete.</b>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            These queries hit their row-count backstop, so the figures shown are a floor,
            not a total: {truncatedCards.join(', ')}. Narrow the date range for exact numbers.
          </p>
        </div>
      )}

      {/* The whole journey, in order, before the individual cards below — it is the
          map; they are the close-ups. Fetches nothing until its own Show is pressed. */}
      <CustomerJourney from={dateRange.from} to={dateRange.to} />
      <Gate k="appHealth" title="App Health">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>App Health</h3>
        {appHealthNotConfigured ? (
          <p className="muted" style={{ margin: 0 }}>
            Not configured yet — create a read-only Sentry Internal Integration token
            (Issue &amp; Event: Read + Project: Read only) and set <code>SENTRY_AUTH_TOKEN</code> in
            the backend's environment. Same least-privilege pattern as the other analytics keys —
            never reuse the bug-scan routine's token for this.
          </p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
            {['customer', 'vendor'].map((appName) => (
              <div key={appName}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>{appName === 'customer' ? 'Customer App' : 'Vendor App'}</div>
                <div className="row-between"><span className="muted">Unresolved issues</span><span>{appHealth?.[appName]?.unresolved ?? '…'}</span></div>
                <div className="row-between"><span className="muted">New issues (7d)</span><span>{appHealth?.[appName]?.newIssues ?? '…'}</span></div>
              </div>
            ))}
          </div>
        )}
      </div>
      </Gate>

      <Gate k="retention" title="Retention (customer app)">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Retention (customer app)</h3>
        <p className="muted" style={{ marginTop: -6, marginBottom: 16 }}>
          Of everyone whose first-ever screen view fell on a given day, what fraction came back
          the next day (D1), a week later (D7), or a month later (D30). Cohorts too recent to
          have reached a mark are excluded from it, so a fresh cohort's unavoidable 0% can't
          drag the average down and look like a regression.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 24 }}>
          {[
            { key: 'd1', title: 'D1 — next day', color: 'var(--maroon)' },
            { key: 'd7', title: 'D7 — after a week', color: 'var(--amber)' },
            { key: 'd30', title: 'D30 — after a month', color: 'var(--green)' },
          ].map((r) => (
            <div key={r.key}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>{r.title}</div>
              <FunnelRow
                label="Returned"
                count={retention?.[r.key]?.returned ?? 0}
                total={retention?.[r.key]?.cohortSize ?? 0}
                color={r.color}
              />
              <span className="muted">
                Cohort size: {retention?.[r.key]?.cohortSize ?? 0}
                {retention?.[r.key]?.cohortsCounted != null && ` · ${retention[r.key].cohortsCounted} cohorts`}
              </span>
            </div>
          ))}
        </div>

        {/* The blended figures above show the LEVEL; this shows the TREND, which is the
            only thing retention is actually useful for. The card used to show pooled
            averages alone, so "is retention improving" was unanswerable. */}
        {retention?.cohorts?.length > 0 && (
          <div style={{ marginTop: 24 }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Retention by cohort day</div>
            <div className="table-wrap">
              <ResponsiveContainer width="100%" height={240} minWidth={480}>
                <LineChart data={retention.cohorts.map((c) => ({
                  day: formatDateLabel(c.day),
                  D1: c.cohortSize > 0 ? Math.round((c.d1 / c.cohortSize) * 1000) / 10 : 0,
                  D7: c.cohortSize > 0 ? Math.round((c.d7 / c.cohortSize) * 1000) / 10 : 0,
                  D30: c.cohortSize > 0 ? Math.round((c.d30 / c.cohortSize) * 1000) / 10 : 0,
                }))}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="day" fontSize={12} />
                  <YAxis fontSize={12} unit="%" />
                  <Tooltip formatter={(v) => `${v}%`} />
                  <Legend />
                  <Line type="monotone" dataKey="D1" stroke="var(--maroon)" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="D7" stroke="var(--amber)" strokeWidth={2} dot={false} />
                  <Line type="monotone" dataKey="D30" stroke="var(--green)" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}
      </div>
      </Gate>

      <Gate k="revenue" title="Daily Revenue">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Daily Revenue</h3>
        <p className="muted" style={{ marginTop: -6, marginBottom: 16 }}>
          From paid wallet recharges — Supabase, not PostHog, so this is real money regardless
          of the environment toggle above (a paid recharge is never "test" data).
        </p>
        <div style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer>
            <BarChart data={revenue?.points || []}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="day" tick={{ fontSize: 11 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v) => `₹${v}`} />
              <Bar dataKey="revenue" name="Revenue (₹)" fill="var(--maroon)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16, marginTop: 16, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>Chat</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>₹{(revenueByType?.chat ?? 0).toLocaleString('en-IN')}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>Call</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>₹{(revenueByType?.call ?? 0).toLocaleString('en-IN')}</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>Video</div>
            <div style={{ fontSize: 20, fontWeight: 600 }}>₹{(revenueByType?.video ?? 0).toLocaleString('en-IN')}</div>
          </div>
        </div>
      </div>
      </Gate>

      <Gate k="paymentFunnel" title="Payment Funnel">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ marginBottom: 4 }}>
          <h3 style={{ margin: 0 }}>Payment Funnel</h3>
        </div>
        <p className="muted" style={{ marginTop: 6, marginBottom: 16 }}>
          Every recharge a customer started, and how many actually completed. A failed/abandoned
          Razorpay checkout is otherwise invisible — this is the only place it shows up.
        </p>
        <FunnelRow
          label="Started"
          count={paymentFunnel?.total ?? 0}
          total={paymentFunnel?.total ?? 0}
          color="var(--maroon)"
        />
        <FunnelRow
          label="Paid"
          count={paymentFunnel?.paid ?? 0}
          total={paymentFunnel?.total ?? 0}
          color="var(--maroon)"
        />
        <div className="row-between" style={{ marginTop: 8 }}>
          <span className="muted">Failed</span>
          <span>{paymentFunnel?.failed ?? 0}</span>
        </div>
      </div>
      </Gate>

      <Gate k="customerSplit" title="New vs. Returning Customer Revenue">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>New vs. Returning Customer Revenue</h3>
        <p className="muted" style={{ marginTop: -6, marginBottom: 16 }}>
          "New" = this was that customer's first paid recharge ever. Revenue coming mostly from
          returning customers means people are sticking around; mostly-new means you're
          constantly acquiring but not retaining.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>New customers</div>
            <div style={{ fontSize: 22, fontWeight: 600 }}>₹{(customerSplit?.new?.revenue ?? 0).toLocaleString('en-IN')}</div>
            <div className="muted" style={{ fontSize: 12 }}>{customerSplit?.new?.count ?? 0} recharge(s)</div>
          </div>
          <div>
            <div className="muted" style={{ fontSize: 12 }}>Returning customers</div>
            <div style={{ fontSize: 22, fontWeight: 600 }}>₹{(customerSplit?.returning?.revenue ?? 0).toLocaleString('en-IN')}</div>
            <div className="muted" style={{ fontSize: 12 }}>{customerSplit?.returning?.count ?? 0} recharge(s)</div>
          </div>
        </div>
      </div>
      </Gate>

      <Gate k="sessionVolume" title="Daily Session Volume">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Daily Session Volume</h3>
        <p className="muted" style={{ marginTop: -6, marginBottom: 16 }}>
          Call + chat sessions per day and total minutes — also Supabase-sourced, real data.
        </p>
        <div style={{ width: '100%', height: 240 }}>
          <ResponsiveContainer>
            <LineChart data={sessionVolume?.points || []}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="day" tick={{ fontSize: 11 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip />
              <Legend />
              <Line type="monotone" dataKey="sessions" name="Sessions" stroke="var(--maroon)" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="minutes" name="Minutes" stroke="var(--amber)" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
      </Gate>

      <Gate k="trend" title="Daily Screen Views">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Daily Screen Views</h3>
        <div style={{ width: '100%', height: 280 }}>
          <ResponsiveContainer>
            <LineChart data={trend}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="day" tick={{ fontSize: 11 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip />
              <Legend />
              <Line type="monotone" dataKey="customer" name="Customer App" stroke="#6b1f2a" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="vendor" name="Vendor App" stroke="#c98a2c" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
      </Gate>

      <Gate k="authFunnel" title="New Customer Funnel (signup / login)">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <h3 style={{ margin: 0 }}>New Customer Funnel — {authFunnel?.label || 'Signup'}</h3>
          <div className="btn-group">
            {AUTH_FUNNEL_TYPES.map((f) => (
              <button
                key={f.key}
                className={`btn sm ${authFunnelType === f.key ? '' : 'ghost'}`}
                onClick={() => setAuthFunnelType(f.key)}
              >{f.label}</button>
            ))}
          </div>
        </div>
        <p className="muted" style={{ marginTop: 10, marginBottom: 16 }}>
          Where new customers actually drop off — every arrow below is a real leak, not just
          a name. Switch between Signup and Login above to see either funnel.
        </p>
        {authFunnel?.stages?.length ? (
          <>
            <StepFunnel stages={authFunnel.stages} />
            {authFunnel?.note && (
              <p className="muted" style={{ fontSize: 12, marginTop: 10, marginBottom: 0 }}>
                {authFunnel.note}
              </p>
            )}
          </>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {authFunnel?.error ? 'Could not load this funnel right now.' : 'Loading…'}
          </p>
        )}

        {/* The funnel above shows WHERE people fall out; these show WHY. The apps have
            been sending a `reason` on every signup_failed/login_failed all along and
            nothing read it, so a cliff in the funnel came with no explanation. */}
        {(() => {
          const rows = (authFunnelType === 'login' ? authFailures?.login : authFailures?.signup) || [];
          if (!rows.length) return null;
          const total = rows.reduce((s, r) => s + r.count, 0);
          return (
            <div style={{ marginTop: 22 }}>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>
                Failure reasons ({total} total)
              </div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Reason</th><th>Count</th><th>Share</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.reason}>
                        <td>{formatSectionLabel(r.reason)}</td>
                        <td>{r.count}</td>
                        <td>{total > 0 ? Math.round((r.count / total) * 100) : 0}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })()}
      </div>
      </Gate>

      {/* ── Signup -> first consultation ── */}
      {/* Every tap of the first journey, so a drop can be pinned to one screen. */}
      <Gate k="onboardingJourney" title="First Journey — every step">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>First Journey — every step</h3>
        <p className="muted" style={{ marginTop: 6, marginBottom: 16 }}>
          From opening the app to finishing the free 5-minute chat and sharing the
          referral, one row per tap. The first three rows count everyone who reached
          the sign-in screen in these dates; from <b>OTP verified</b> down it follows
          the customers who signed up in these dates, including what they did later.
          Steps that only exist in newer app versions read low until that version is
          on enough phones.
        </p>
        {journey?.stages?.length ? (
          <StepFunnel stages={journey.stages} baseLabel="opened the app" />
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {journey?.error ? 'Could not load this journey right now.' : 'Loading…'}
          </p>
        )}
      </div>
      </Gate>

      {/* ── The gift-box reveal, tap by tap ── */}
      {/* Universal since 2026-10-10 (commit 0ef3662) — every signed-out first open sees
          this, not just one ad campaign's installs. Separate from "First Journey" above
          because it happens BEFORE sign-in/signup, so it is not part of that cohort. */}
      <Gate k="giftReveal" title="Gift Box Reveal — first open">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Gift Box Reveal — first open</h3>
        <p className="muted" style={{ marginTop: 6, marginBottom: 16 }}>
          Every signed-out visitor sees the closed gift box once, on their very first
          cold start — how many saw it, how many tapped it open, how many then pressed
          the gold &ldquo;Yes! I want my free call&rdquo; button versus the ✕. Rows
          marked <span style={{ color: '#A33' }}>↘</span> are drop-offs (left without
          continuing). This is from PostHog, so it is subject to analytics consent.
        </p>
        {giftReveal?.reveal?.available ? (
          <GiftRevealTable events={giftReveal.reveal.events || []} />
        ) : giftReveal?.reveal ? (
          <p className="muted" style={{ margin: 0 }}>
            Not available — {giftReveal.reveal.reason || 'PostHog is not reachable'}.
          </p>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {giftReveal?.error ? 'Could not load this funnel right now.' : 'Loading…'}
          </p>
        )}
      </div>
      </Gate>

      <Gate k="signupToConsult" title="Signup to First Consultation">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Signup to First Consultation</h3>
        <p className="muted" style={{ marginTop: 6, marginBottom: 16 }}>
          The one number that shows whether the short signup worked: of the people who opened
          signup, how many ended up talking to an astrologer. Birth details are now asked
          before the first chat or call instead of during signup, so watch the bottom of this
          funnel, not just signups. From <b>Account created</b> down, it follows the customers
          who signed up in the selected dates, including anything they did afterwards.
          Signups from before the short signup went live have no name, Namaste or birth-details
          step, so those stages only count newer signups.
        </p>
        {signupConsult?.stages?.length ? (
          <StepFunnel stages={signupConsult.stages} baseLabel="opened signup" />
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {signupConsult?.error ? 'Could not load this funnel right now.' : 'Loading…'}
          </p>
        )}
      </div>
      </Gate>

      {/* ── Free Introductory Call Funnel ── */}
      <Gate k="freeCall" title="Free Introductory Call Funnel">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Free Introductory Call Funnel (customer app)</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
              Conversion of first-time customers from promotional offer impression to answered consultation call.
            </p>
          </div>
          <div className="btn-group">
            <Link to="/free-call-bookings" className="btn secondary sm">View Bookings</Link>
            <Link to="/free-call-settings" className="btn ghost sm">Settings</Link>
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          {freeCallFunnel?.stages?.length ? (
            <>
              <StepFunnel stages={freeCallFunnel.stages} baseLabel="offer shown" />
              <p className="muted" style={{ fontSize: 12, marginTop: 10, marginBottom: 0 }}>
                The last stage comes from the bookings table, not from app events — these calls are
                dialled from the astrologer's phone, so nothing in the customer app can observe one
                being answered. It counts the bookings made in this range that the astrologer has
                since marked done.
              </p>
            </>
          ) : (
            <p className="muted" style={{ margin: 0 }}>No free call offer activity in this range.</p>
          )}
        </div>

        <div className="row-between" style={{ marginTop: 16, flexWrap: 'wrap', gap: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span className="muted">
              Dismissed Offer: <strong style={{ color: 'var(--text-primary)' }}>{freeCallFunnel?.dismissed ?? 0}</strong>
              {freeCallFunnel?.dismissBreakdown?.length > 0 && (
                <span style={{ fontSize: 12, marginLeft: 4 }}>
                  ({freeCallFunnel.dismissBreakdown.map((d) => `${d.step}: ${d.count}`).join(', ')})
                </span>
              )}
            </span>
            <span className="muted">
              Booking Failures: <strong style={{ color: (freeCallFunnel?.failed ?? 0) > 0 ? 'var(--red)' : 'inherit' }}>{freeCallFunnel?.failed ?? 0}</strong>
            </span>
            <span className="muted">
              Missed by astrologer: <strong style={{ color: (freeCallFunnel?.outcomes?.missed ?? 0) > 0 ? 'var(--red)' : 'inherit' }}>{freeCallFunnel?.outcomes?.missed ?? 0}</strong>
            </span>
            <span className="muted">
              Still upcoming: <strong style={{ color: 'var(--text-primary)' }}>{freeCallFunnel?.outcomes?.booked ?? 0}</strong>
            </span>
            <span className="muted">
              Cancelled: <strong style={{ color: 'var(--text-primary)' }}>{freeCallFunnel?.outcomes?.cancelled ?? 0}</strong>
            </span>
          </div>
        </div>
      </div>
      </Gate>

      {/* ── Free 5-Minute Chat Funnel ── */}
      <Gate k="freeChat" title="Free 5-Minute Chat Funnel">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Free 5-Minute Chat Funnel (customer app)</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
              New customers from seeing the free chat offer to recharging their wallet. Counted as people.
              "Recharged Wallet" includes recharges made after the selected dates.
              {freeChatFunnel && !freeChatFunnel.messageTracked && ' "Sent a Message" appears once the next app update is live.'}
            </p>
          </div>
          <div className="btn-group">
            <Link to="/free-bot-chat" className="btn ghost sm">Settings</Link>
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          {freeChatFunnel?.stages?.some((s) => s.count > 0) ? (
            <StepFunnel stages={freeChatFunnel.stages} baseLabel="offer shown" />
          ) : (
            <p className="muted" style={{ margin: 0 }}>No free chat activity in this range.</p>
          )}
        </div>

        <div className="row-between" style={{ marginTop: 16, flexWrap: 'wrap', gap: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span className="muted">
              Dismissed Offer: <strong style={{ color: 'var(--text-primary)' }}>{freeChatFunnel?.dismissed ?? 0}</strong>
            </span>
            <span className="muted">
              Left Early: <strong style={{ color: (freeChatFunnel?.endedEarly ?? 0) > 0 ? 'var(--amber)' : 'inherit' }}>{freeChatFunnel?.endedEarly ?? 0}</strong>
            </span>
            <span className="muted">
              AI Fell Back to Scripted Replies: <strong style={{ color: (freeChatFunnel?.aiFallback ?? 0) > 0 ? 'var(--red)' : 'inherit' }}>{freeChatFunnel?.aiFallback ?? 0}</strong>
            </span>
          </div>
        </div>
      </div>
      </Gate>

      {/* ── Forced Update Response ── */}
      <Gate k="forcedUpdate" title="Forced Update: Did They Comply?">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Forced Update: Did They Comply? (customer app)</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
              What people did when they were locked out by a required update. Counted as people,
              so one person pressing back six times is one person giving up, not six.
            </p>
          </div>
          <div className="btn-group">
            <Link to="/app-prompts" className="btn ghost sm">Settings</Link>
          </div>
        </div>

        {(forcedUpdate?.shown ?? 0) > 0 ? (
          <>
            <div className="stat-grid" style={{ marginTop: 16 }}>
              <div className="stat">
                <span className="stat-label">Shown a forced update</span>
                <span className="stat-value">{forcedUpdate.shown}</span>
              </div>
              <div className="stat">
                <span className="stat-label">Tapped Update now</span>
                <span className="stat-value" style={{ color: 'var(--green)' }}>
                  {forcedUpdate.accepted}
                  <small className="muted" style={{ fontSize: 13, fontWeight: 400, marginLeft: 6 }}>
                    {Math.round((forcedUpdate.accepted / forcedUpdate.shown) * 100)}%
                  </small>
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">Pressed back to escape</span>
                <span className="stat-value" style={{ color: forcedUpdate.backPressed > 0 ? 'var(--amber)' : 'inherit' }}>
                  {forcedUpdate.backPressed}
                </span>
              </div>
              <div className="stat">
                <span className="stat-label">Did nothing after</span>
                <span className="stat-value" style={{ color: forcedUpdate.walkedAway > 0 ? 'var(--red)' : 'inherit' }}>
                  {forcedUpdate.walkedAway}
                </span>
              </div>
            </div>

            {/* Both caveats are on the card on purpose. Without them "Did nothing after"
                reads as a churn count and the missing uninstall number reads as zero. */}
            <p className="muted" style={{ margin: '14px 0 0', fontSize: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <b>Uninstalls are not here and cannot be.</b> Android never tells an app it is being
              removed, so no in-app number can exist for it — check Play Console → Statistics → Uninstalls
              and line it up against the dates you had the forced update on.
              <br />
              <b>"Did nothing after"</b> means their last activity of any kind was within a minute of
              seeing the prompt. It is a proxy for walking away, not proof — and anyone shown the prompt
              right at the end of the selected range counts here simply because the range ended, so read
              it over a period that has already closed rather than over today.
            </p>
          </>
        ) : (
          <p className="muted" style={{ margin: '16px 0 0' }}>
            No forced update has been shown to anyone in this range.
          </p>
        )}
      </div>
      </Gate>

      <Gate k="funnel" title="Call & Chat Funnel">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between">
          <h3 style={{ margin: 0 }}>Call &amp; Chat Funnel (customer app)</h3>
        </div>
        <p className="muted" style={{ marginTop: 10, marginBottom: 16 }}>
          Of everyone who tapped Call or Chat, how many actually connected. Counted as
          <b> attempts</b>, not people — one person trying five times is five attempts.
          (The Remedies funnel below counts distinct people instead, because it's a
          drop-off question; the two percentages aren't directly comparable.) Customer-only —
          the vendor app only ever accepts, never initiates. <b>Why</b> the rest didn't
          connect is broken out in the two cards below.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 10 }}>Call</div>
            <FunnelRow label="Initiated" count={funnel?.call?.initiated ?? 0} total={funnel?.call?.initiated ?? 0} color="var(--maroon)" />
            <FunnelRow label="Connected" count={funnel?.call?.connected ?? 0} total={funnel?.call?.initiated ?? 0} color="var(--maroon)" />
          </div>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 10 }}>Chat</div>
            <FunnelRow label="Initiated" count={funnel?.chat?.initiated ?? 0} total={funnel?.chat?.initiated ?? 0} color="var(--amber)" />
            <FunnelRow label="Connected" count={funnel?.chat?.connected ?? 0} total={funnel?.chat?.initiated ?? 0} color="var(--amber)" />
          </div>
        </div>
      </div>
      </Gate>

      {/* ── Why attempts didn't connect ── */}
      <Gate k="requestOutcomes" title="Why requests didn't connect">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Why requests didn't connect</h3>
        <p className="muted" style={{ marginTop: 10, marginBottom: 16 }}>
          The outcome of every request that actually reached an astrologer, read straight from
          the database — so it's exact, and it covers history from before any analytics
          existed. <b>Rejected</b> and <b>missed</b> are the astrologer's doing;
          <b> cancelled</b> is the customer changing their mind. They look identical in the
          connect rate above and need completely different fixes.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Type</th><th>Requests</th><th>Accepted</th><th>Rejected</th>
                <th>Missed</th><th>Cancelled</th><th>Accept rate</th>
              </tr>
            </thead>
            <tbody>
              {[
                { key: 'chat', label: 'Chat' },
                { key: 'audio', label: 'Audio call' },
                { key: 'video', label: 'Video call' },
                { key: 'combined', label: 'All' },
              ].map((r) => {
                const b = requestOutcomes?.[r.key];
                const rate = b?.total > 0 ? Math.round((b.accepted / b.total) * 1000) / 10 : 0;
                return (
                  <tr key={r.key} style={r.key === 'combined' ? { fontWeight: 600 } : undefined}>
                    <td>{r.label}</td>
                    <td>{b?.total ?? 0}</td>
                    <td>{b?.accepted ?? 0}</td>
                    <td>{b?.rejected ?? 0}</td>
                    <td>{b?.missed ?? 0}</td>
                    <td>{b?.cancelled ?? 0}</td>
                    <td style={{ color: rate < 50 ? 'var(--red)' : rate < 75 ? 'var(--amber)' : 'var(--green)' }}>
                      {rate}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      </Gate>

      {/* ── Attempts blocked before a request row ever existed ── */}
      <Gate k="blockedAttempts" title="Blocked before the request was even sent">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Blocked before the request was even sent</h3>
        <p className="muted" style={{ marginTop: 10, marginBottom: 16 }}>
          Customers who tried to start a consult and were stopped by a check first, so no
          request row exists and the table above can't see them. <b>Low balance</b> is a
          direct revenue leak — those customers wanted to pay and couldn't.
        </p>
        {(blockedAttempts?.reasons?.length ?? 0) === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No blocked attempts in this range.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Reason</th><th>Attempts</th><th>Share</th><th>By intent</th></tr>
              </thead>
              <tbody>
                {blockedAttempts.reasons.map((r) => (
                  <tr key={r.reason}>
                    <td>{formatSectionLabel(r.reason)}</td>
                    <td>{r.count}</td>
                    <td>{blockedAttempts.total > 0 ? Math.round((r.count / blockedAttempts.total) * 100) : 0}%</td>
                    <td className="muted">
                      {Object.entries(r.byIntent || {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </Gate>

      {/* ── Per-astrologer performance ──
          Nothing on this page was broken down per astrologer before, so an astrologer
          who rejects or misses most requests was indistinguishable from one who accepts
          everything — on a marketplace that's the most consequential difference there is.
          All from Postgres, so it's exact and covers pre-instrumentation history. */}
      <Gate k="astroPerf" title="Astrologer performance">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Astrologer performance</h3>
        <p className="muted" style={{ marginTop: 10, marginBottom: 16 }}>
          Ranked by revenue in the selected range. <b>Accept rate</b> is the supply-side
          number that matters most — a low one means you're losing demand you already paid
          to acquire. <b>Repeat</b> is the share of this astrologer's customers who came
          back for a second session, which is the closest thing to a quality signal that
          doesn't depend on anyone leaving a review.
        </p>
        {astroPerf.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No astrologer activity in this range.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Astrologer</th><th>Requests</th><th>Accept rate</th><th>Rejected</th>
                  <th>Missed</th><th>Sessions</th><th>Minutes</th><th>Revenue (₹)</th>
                  <th>Customers</th><th>Repeat</th><th>Rating</th>
                </tr>
              </thead>
              <tbody>
                {astroPerf.map((a) => (
                  <tr key={a.astrologerId}>
                    <td>
                      {a.name}
                      {a.badge && <span className="badge blue" style={{ marginLeft: 6 }}>{a.badge}</span>}
                    </td>
                    <td>{a.requests}</td>
                    <td style={{ color: a.requests === 0 ? 'inherit' : a.acceptRatePercent < 50 ? 'var(--red)' : a.acceptRatePercent < 75 ? 'var(--amber)' : 'var(--green)' }}>
                      {a.requests === 0 ? '—' : `${a.acceptRatePercent}%`}
                    </td>
                    <td>{a.rejected}</td>
                    <td>{a.missed}</td>
                    <td>{a.sessions}</td>
                    <td>{a.minutes}</td>
                    <td>{a.revenue.toLocaleString('en-IN')}</td>
                    <td>{a.uniqueCustomers}</td>
                    <td>{a.uniqueCustomers === 0 ? '—' : `${a.repeatRatePercent}%`}</td>
                    <td>{a.totalReviews > 0 ? `${a.rating.toFixed(1)} (${a.totalReviews})` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      </Gate>

      {/* ── Remedies commerce funnel ──
          Was pointed at three events (remedy_buy_now_clicked / remedy_place_order_clicked /
          remedy_order_placed) that no longer exist anywhere in the app after the cart
          rewrite, so it rendered 0 → 0 → 0 permanently and read as "nobody is buying".
          Now driven by the five events the cart flow actually fires. */}
      <Gate k="remediesFunnel" title="Remedies Purchase Funnel">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Remedies Purchase Funnel (customer app)</h3>
        <p className="muted" style={{ marginTop: 10, marginBottom: 16 }}>
          The full cart journey, counted as <b>distinct people</b> per stage. "Order placed"
          only counts a confirmed order, not an attempt.
        </p>
        <StepFunnel stages={remediesFunnel?.stages ?? []} baseLabel="added to cart" />
        <div className="row-between" style={{ marginTop: 16, flexWrap: 'wrap', gap: 12 }}>
          <span className="muted">
            Payments failed: <b>{remediesFunnel?.paymentFailed ?? 0}</b> people
          </span>
          <span className="muted">
            Tapped a category you aren't delivering yet:{' '}
            <b>{remediesFunnel?.blockedCategoryTapped ?? 0}</b> people
          </span>
        </div>
      </div>
      </Gate>

      {/* ── Wallet Recharge Funnel ── */}
      <Gate k="wallet" title="Wallet Recharge Funnel">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>Wallet Recharge Funnel (customer app)</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
              Conversion of customers adding balance to their wallet via Razorpay checkout.
            </p>
          </div>
        </div>

        <div style={{ marginTop: 16 }}>
          {walletFunnel?.stages?.length ? (
            <StepFunnel stages={walletFunnel.stages} baseLabel="opened wallet" />
          ) : (
            <p className="muted" style={{ margin: 0 }}>No wallet recharge activity in this range.</p>
          )}
        </div>

        <div className="row-between" style={{ marginTop: 16, flexWrap: 'wrap', gap: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 13 }}>
            <span className="muted">
              Recharge Failures / Cancellations:{' '}
              <strong style={{ color: (walletFunnel?.failed ?? 0) > 0 ? 'var(--red)' : 'inherit' }}>
                {walletFunnel?.failed ?? 0}
              </strong>
            </span>
            {walletFunnel?.failures?.length > 0 && (
              <span className="muted">
                Failure Breakdown: {walletFunnel.failures.map((f) => `${f.reason}: ${f.count}`).join(', ')}
              </span>
            )}
          </div>
        </div>
      </div>
      </Gate>

      {/* ── Astrology Services & Free Tools Engagement Breakdown ── */}
      <Gate k="services" title="Astrology Services & Free Tools Engagement">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Astrology Services &amp; Free Tools Engagement</h3>
        <p className="muted" style={{ marginTop: 4, marginBottom: 16, fontSize: 13 }}>
          Unique customer users engaging with daily tools, kundali charts, matchmaking, reports, and video streams.
        </p>
        {(servicesEngagement?.services?.length ?? 0) === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No tool activity recorded in this range.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
            {servicesEngagement.services.map((s) => (
              <div
                key={s.key}
                style={{
                  padding: '12px 14px',
                  borderRadius: 8,
                  background: 'var(--surface-muted, #f8fafc)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontSize: 20 }}>{s.icon}</span>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>{s.label}</div>
                    <span className="muted" style={{ fontSize: 11.5 }}>Active users</span>
                  </div>
                </div>
                <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--maroon)' }}>
                  {s.users.toLocaleString('en-IN')}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      </Gate>

      <Gate k="home" title="Home Screen">
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ margin: 0 }}>Home Screen</h3>
        <p className="muted" style={{ marginTop: 4 }}>
          Customer app only. Every tap on Home — search, banners, category tiles, astrologer
          cards (in all three astrologer sections), free-service/astro-report cards, blog cards,
          review cards, the "View All" links, and the fixed Chat/Call bar — plus where people go
          immediately after Home, and how often Home is the last screen before they leave a session.
        </p>
        <div className="two-col" style={{ marginTop: 12 }}>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 10 }}>Taps by section</div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Section</th><th>Taps</th></tr></thead>
                <tbody>
                  {loading && <tr><td colSpan={2} className="empty">Loading…</td></tr>}
                  {!loading && homeInteractions.length === 0 && (
                    <tr><td colSpan={2} className="empty">No home-screen taps recorded yet.</td></tr>
                  )}
                  {homeInteractions.map((s) => (
                    <tr key={s.section}>
                      <td>{formatSectionLabel(s.section)}</td>
                      <td className="muted">{s.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 10 }}>Where people go after Home</div>
            <div className="stat-grid" style={{ marginBottom: 12 }}>
              <div className="stat">
                <div className="stat-label">Home views</div>
                <div className="stat-value">{homeFlow?.totalHomeViews ?? 0}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Left app from Home</div>
                <div className="stat-value">{homeFlow?.exitRatePercent ?? 0}%</div>
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Next screen</th><th>Sessions</th></tr></thead>
                <tbody>
                  {loading && <tr><td colSpan={2} className="empty">Loading…</td></tr>}
                  {!loading && (homeFlow?.nextScreens || []).length === 0 && (
                    <tr><td colSpan={2} className="empty">No navigation data yet.</td></tr>
                  )}
                  {(homeFlow?.nextScreens || []).map((s) => (
                    <tr key={s.screen}>
                      <td>{s.screen}</td>
                      <td className="muted">{s.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
      </Gate>

      <Gate k="topScreens" title="Top Screens">
      <div className="card" style={{ marginTop: 18 }}>
        <div className="row-between">
          <h3 style={{ margin: 0 }}>Top Screens</h3>
          <div className="btn-group">
            {APP_TABS.map((t) => (
              <button
                key={t.key}
                className={`btn sm ${appTab === t.key ? '' : 'ghost'}`}
                onClick={() => setAppTab(t.key)}
              >{t.label}</button>
            ))}
          </div>
        </div>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table>
            <thead><tr><th>Screen</th><th>Views</th></tr></thead>
            <tbody>
              {loading && <tr><td colSpan={2} className="empty">Loading…</td></tr>}
              {!loading && topScreens.length === 0 && <tr><td colSpan={2} className="empty">No screen views yet.</td></tr>}
              {topScreens.map((s) => (
                <tr key={s.screen}>
                  <td>{s.screen}</td>
                  <td className="muted">{s.views}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      </Gate>
    </div>
  );
}
