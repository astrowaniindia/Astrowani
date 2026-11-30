import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, BarChart, Bar,
} from 'recharts';
import {
  money, num, compactMoney, useLivePoll, Delta, Tile, PANEL, PANEL_TITLE, chartTooltip,
  useBirdEyeBody, BirdEyeStyles, BirdEyeHeader,
} from '../components/birdEye/shared';

/**
 * BIRD EYE — the whole platform on ONE SCREEN. No scrolling. Ever.
 *
 * THAT CONSTRAINT IS THE FEATURE, not a styling choice. A page you scroll is a report,
 * and a report is something you read occasionally; this is meant to be left open on a
 * second monitor and taken in at a glance, the way a dashboard in a control room is. The
 * moment it scrolls, the half below the fold stops being seen and it has quietly become
 * another analytics page.
 *
 * SO EVERYTHING HERE IS FIGHTING FOR FIXED SPACE, and that is what makes the screen
 * honest: a new metric cannot be "added", it can only REPLACE one. The grid below is
 * four fixed bands — header, twelve tiles, two charts, one queue strip — and it fills
 * exactly the viewport height. If something new deserves a place, something else has to
 * lose one. Do not add a band, and do not let a band grow its own scrollbar.
 *
 * HOW THE HEIGHT IS PINNED. The admin shell gives `.main-content` 32px/56px of padding
 * inside a `.content-wrap` that is `height: 100vh; overflow-y: auto`. A page cannot fill
 * that exactly without neutralising the padding, so this component tags <body> while it
 * is mounted and removes the tag on unmount — scoped, reversible, and it leaves
 * styles.css alone so no other page is affected.
 *
 * Numbers, days, pacing and polling rates: see src/birdEyeRoutes.js, which explains why
 * today is compared against the same hours of yesterday and why there are four endpoints
 * rather than one.
 */

// Poll intervals, in ms, matched to what each number can actually change in.
const PULSE_MS = 10_000;
const TODAY_MS = 30_000;
const TREND_MS = 120_000;

// Both charts are TODAY, hour by hour. There is no range control and no range
// constant, because this screen has exactly one range: today. A fortnight of daily
// points answers "how has the month gone", which is Analytics' question and reads as a
// contradiction sitting under twelve tiles that all say "today".

/** The screen's range filter. Keys match RANGE_DEFS in src/birdEyeRoutes.js. */
const RANGE_KEYS = ['today', 'yesterday', '7d', '30d'];
const RANGE_TEXT = {
  today: { button: 'Today', short: 'today', word: 'today', chart: 'today by hour', subtitle: 'Today so far, against the same hours yesterday' },
  yesterday: { button: 'Yesterday', short: 'yesterday', word: 'yesterday', chart: 'yesterday by hour', subtitle: 'Yesterday, against the day before' },
  '7d': { button: '7 days', short: 'last 7 days', word: 'in 7 days', chart: 'last 7 days by day', wideAxis: true, subtitle: 'Last 7 days, against the 7 days before' },
  '30d': { button: '30 days', short: 'last 30 days', word: 'in 30 days', chart: 'last 30 days by day', wideAxis: true, subtitle: 'Last 30 days, against the 30 days before' },
};

/** The six sign-up-flow lines. Two start off: they sit on top of a neighbour. */
const SIGNUP_SERIES = [
  { key: 'shown', label: 'Gift shown', colour: '#9aa5b1', on: true },
  { key: 'opened', label: 'Opened', colour: 'var(--gold-dark)', on: false },
  { key: 'card', label: 'Card shown', colour: 'var(--sky)', on: true },
  { key: 'signedIn', label: 'Signed in', colour: 'var(--emerald)', on: true },
  { key: 'rang', label: 'Rang', colour: 'var(--indigo)', on: true },
  { key: 'answered', label: 'Answered', colour: 'var(--maroon)', on: true },
];

/**
 * Short names for the queue strip.
 *
 * The backend's labels ("Astrologers to approve") are written for a page with room; in a
 * six-across strip every one of them truncates to "Astrologer…", which is worse than a
 * shorter name chosen on purpose. The full label stays as the link's tooltip, and an
 * unmapped key falls through to the server's wording rather than disappearing.
 */
const QUEUE_SHORT = {
  astrologers: 'Approvals',
  withdrawals: 'Payouts',
  flags: 'Contact flags',
  moderation: 'Reports',
  support: 'Support',
  orders: 'Orders',
};

export default function BirdEye() {
  const [paused, setPaused] = useState(false);
  const [series, setSeries] = useState(() => new Set(SIGNUP_SERIES.filter((s) => s.on).map((s) => s.key)));

  useBirdEyeBody();

  const pulse = useLivePoll('/api/admin/bird-eye/pulse', PULSE_MS, { paused });
  // ONE range for the whole screen. The four live tiles and the queue strip ignore it on
  // purpose: they describe this moment, not a period.
  const [range, setRange] = useState('today');
  const rangeParams = { range };
  const today = useLivePoll('/api/admin/bird-eye/today', TODAY_MS, { paused, params: rangeParams });
  const trends = useLivePoll('/api/admin/bird-eye/trends', TREND_MS, { paused, params: rangeParams });
  const signup = useLivePoll('/api/admin/bird-eye/signup-trend', TREND_MS, { paused, params: rangeParams });
  const channels = useLivePoll('/api/admin/bird-eye/channels', TODAY_MS, { paused, params: rangeParams });
  // useLivePoll does not refetch when params change, so a new range asks for it here.
  useEffect(() => {
    today.reload(); trends.reload(); signup.reload(); channels.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);
  // Until a panel's answer for the NEW range arrives it shows nothing, rather than the
  // old range's numbers under the new range's name.
  const fresh = (poll) => poll.data?.range === range;
  const period = RANGE_TEXT[range];

  const a = pulse.data?.astrologers || {};
  const s = pulse.data?.sessions || {};
  const ring = pulse.data?.ringing || {};
  const live = pulse.data?.live || {};

  const t = (fresh(today) && today.data?.today) || {};
  const y = (fresh(today) && today.data?.yesterday) || {};
  const health = (fresh(today) && today.data?.health) || {};
  const queues = today.data?.queues || [];
  const waiting = queues.reduce((sum, q) => sum + (q.count || 0), 0);
  const connectRate = health.calls ? Math.round((health.connected / health.calls) * 100) : null;

  const dash = pulse.loading ? '…' : null;
  const tDash = today.loading || !fresh(today) ? '…' : null;

  // A line needs two points. In the first hour after midnight IST each chart holds
  // exactly one, and with dot={false} recharts draws literally nothing — so every night
  // the panels would sit blank for an hour and read as "the feed is broken" rather than
  // "the day just started". Dots are turned on while the day is too young for a line.
  const signupPoints = (fresh(signup) && signup.data?.points) || [];
  const trendPoints = (fresh(trends) && trends.data?.points) || [];
  // Until the new range's answer arrives, show nothing rather than the old range's bars
  // under the new range's name.
  const channelsFresh = fresh(channels);
  const channelRows = channelsFresh ? (channels.data?.channels || []) : [];
  const curLabel = channels.data?.label || 'Today';
  const prevLabel = channels.data?.prevLabel || 'Yesterday (same hours)';
  const otherLine = (!channelsFresh ? [] : channels.data?.otherSources || []).map((o) => `${o.source} (${o.n})`).join(', ');
  const dotFor = (points) => (points.length <= 2 ? { r: 2.6 } : false);

  const toggle = (key) => setSeries((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const refreshAll = () => { pulse.reload(); today.reload(); trends.reload(); signup.reload(); channels.reload(); };

  return (
    <>
      <BirdEyeStyles />

      <div
        className="bird-eye-grid"
        style={{
          height: '100%',
          display: 'grid',
          // header · tiles · charts (takes what is left) · queues
          gridTemplateRows: 'auto auto minmax(0, 1fr) auto',
          gap: 8,
          padding: '10px 14px 12px',
          boxSizing: 'border-box',
          overflow: 'hidden',
        }}
      >
        {/* ── Header ───────────────────────────────────────────────────────── */}
        <BirdEyeHeader
          title="Bird Eye"
          subtitle={period.subtitle}
          extra={(
            <div style={{ display: 'inline-flex', gap: 2, padding: 2, borderRadius: 999, background: 'var(--border-light)', flexShrink: 0 }}>
              {RANGE_KEYS.map((key) => {
                const on = range === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRange(key)}
                    title={`Show ${RANGE_TEXT[key].button.toLowerCase()}`}
                    style={{
                      cursor: 'pointer', border: 'none', borderRadius: 999,
                      padding: '3px 10px', fontSize: 11, fontWeight: 700, lineHeight: 1.3,
                      width: 'auto', whiteSpace: 'nowrap',
                      background: on ? 'var(--maroon)' : 'transparent',
                      color: on ? '#fff' : 'var(--text-secondary)',
                    }}
                  >
                    {RANGE_TEXT[key].button}
                  </button>
                );
              })}
            </div>
          )}
          paused={paused}
          onTogglePause={() => setPaused((p) => !p)}
          onRefresh={refreshAll}
          at={pulse.at}
        />

        {/* ── Twelve tiles: four live, eight for today ──────────────────────── */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
          gridAutoRows: '70px',
          gap: 8,
          opacity: (pulse.error && pulse.data) || (today.error && today.data) ? 0.55 : 1,
          transition: 'opacity .2s',
        }}>
          <Tile
            label="Taking work"
            value={dash || num(a.takingWork)}
            accent={a.takingWork ? 'var(--emerald)' : 'var(--crimson)'}
            sub={a.onlineButUnreachable
              ? `${num(a.free)} free · ${num(a.busy)} busy · ${num(a.onlineButUnreachable)} unreachable`
              : `${num(a.free)} free · ${num(a.busy)} busy`}
            subColour={a.onlineButUnreachable ? 'var(--amber)' : undefined}
          />
          <Tile
            label="In progress"
            value={dash || num(s.active)}
            accent="var(--indigo)"
            sub={`${num(s.byType?.chat)} chat · ${num(s.byType?.audio)} call · ${num(s.byType?.video)} video`}
          />
          <Tile
            label="Ringing now"
            value={dash || num(ring.total)}
            accent={ring.total ? 'var(--amber)' : 'var(--border-dark)'}
            sub={`${num(ring.calls)} call · ${num(ring.chats)} chat`}
          />
          <Tile
            label="Live streams"
            value={dash || num(live.streams)}
            accent={live.streams ? 'var(--maroon)' : 'var(--border-dark)'}
            sub={`${num(live.viewers)} watching`}
          />
          <Tile
            label="Money in"
            value={tDash || money(t.moneyIn)}
            accent="var(--emerald)"
            delta={<Delta now={t.moneyIn} before={y.moneyIn} format={money} />}
            sub={`${num(t.rechargesPaid)}/${num(t.rechargeAttempts)} recharges paid`}
          />
          <Tile
            label="Platform share"
            value={tDash || money(t.platformShare)}
            accent="var(--gold-dark)"
            delta={<Delta now={t.platformShare} before={y.platformShare} format={money} />}
            sub="our cut, all sources"
          />

          <Tile
            label="Signups"
            value={tDash || num(t.signups)}
            accent="var(--sky)"
            delta={<Delta now={t.signups} before={y.signups} />}
            sub={`new accounts ${period.word}`}
          />
          <Tile
            label="Consultations"
            value={tDash || num(t.sessions)}
            accent="var(--indigo)"
            delta={<Delta now={t.sessions} before={y.sessions} />}
            sub={`${num(t.paidSessions)} paid`}
          />
          <Tile
            label="Talk minutes"
            value={tDash || num(t.minutes)}
            accent="var(--indigo)"
            delta={<Delta now={t.minutes} before={y.minutes} />}
            sub="billed and free"
          />
          <Tile
            label="Paying customers"
            value={tDash || num(t.payingCustomers)}
            accent="var(--maroon)"
            delta={<Delta now={t.payingCustomers} before={y.payingCustomers} />}
            sub="charged at least once"
          />
          <Tile
            label="Free intro calls"
            value={tDash || num(t.freeCallsAnswered)}
            accent="var(--amber)"
            delta={<Delta now={t.freeCallsAnswered} before={y.freeCallsAnswered} />}
            sub="answered, not just booked"
          />
          <Tile
            label="Calls connected"
            value={tDash || (connectRate === null ? '—' : `${connectRate}%`)}
            accent={connectRate === null ? 'var(--border-dark)'
              : connectRate >= 90 ? 'var(--emerald)'
                : connectRate >= 75 ? 'var(--amber)' : 'var(--crimson)'}
            sub={health.calls
              ? `${num(health.connected)}/${num(health.calls)} carried audio`
              : `no calls ${period.word}`}
            subColour={connectRate !== null && connectRate < 75 ? 'var(--crimson)' : undefined}
          />
        </div>

        {/* ── Three charts, sharing whatever height is left ─────────────────── */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.85fr', gap: 8, minHeight: 0 }}>
          {/* Sign-up flow — LINES, not a funnel. A funnel answers "where do people drop
              out", which you ask once while tuning; these answer "is it better or worse
              than yesterday", which is what a live screen is for. */}
          <div style={PANEL}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
              <h2 style={PANEL_TITLE}>Sign-up flow · {period.chart}</h2>
              <div style={{ flex: 1 }} />
              {SIGNUP_SERIES.map((sr) => {
                const on = series.has(sr.key);
                return (
                  <button
                    key={sr.key}
                    type="button"
                    onClick={() => toggle(sr.key)}
                    title={on ? 'Hide this line' : 'Show this line'}
                    style={{
                      cursor: 'pointer', border: 'none', background: 'none', padding: 0,
                      fontSize: 9.5, fontWeight: 700, lineHeight: 1,
                      color: on ? 'var(--text-secondary)' : 'var(--text-light)',
                      opacity: on ? 1 : 0.5,
                      display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap',
                    }}
                  >
                    <span style={{
                      width: 7, height: 7, borderRadius: '50%',
                      background: on ? sr.colour : 'var(--border-dark)',
                    }} />
                    {sr.label}
                  </button>
                );
              })}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              {signup.error ? (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: 8 }}>
                  {signup.error} Only this panel comes from product analytics; everything
                  else on screen is from the database and unaffected.
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={signupPoints} margin={{ top: 4, right: 6, left: period.wideAxis ? -6 : -22, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" />
                    <XAxis dataKey="label" tick={{ fontSize: 9.5 }} stroke="var(--text-light)" interval="preserveStartEnd" minTickGap={26} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 9.5 }} stroke="var(--text-light)" width={42} />
                    <Tooltip {...chartTooltip} />
                    {SIGNUP_SERIES.filter((sr) => series.has(sr.key)).map((sr) => (
                      <Line key={sr.key} type="monotone" dataKey={sr.key} name={sr.label} stroke={sr.colour} strokeWidth={1.8} dot={dotFor(signupPoints)} isAnimationActive={false} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Money and demand. Two axes: rupees and headcounts differ by orders of
              magnitude, and on one axis the people lines flatten into the floor. */}
          <div style={PANEL}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
              <h2 style={PANEL_TITLE}>Money &amp; demand · {period.chart}</h2>
              <div style={{ flex: 1 }} />
              {[
                ['Recharges', 'var(--emerald)'],
                ['Consultations', 'var(--indigo)'],
                ['Paid', 'var(--maroon)'],
                ['Signups', 'var(--sky)'],
              ].map(([label, colour]) => (
                <span key={label} style={{
                  fontSize: 9.5, fontWeight: 700, color: 'var(--text-secondary)',
                  display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap',
                }}>
                  <span style={{ width: 7, height: 7, borderRadius: '50%', background: colour }} />
                  {label}
                </span>
              ))}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              {trends.error && !trends.data ? (
                <div style={{ fontSize: 11, color: 'var(--crimson)', padding: 8 }}>{trends.error}</div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trendPoints} margin={{ top: 4, right: 2, left: period.wideAxis ? -6 : -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" />
                    <XAxis dataKey="label" tick={{ fontSize: 9.5 }} stroke="var(--text-light)" interval="preserveStartEnd" minTickGap={26} />
                    <YAxis yAxisId="money" tick={{ fontSize: 9.5 }} stroke="var(--text-light)" width={44} tickFormatter={compactMoney} />
                    <YAxis yAxisId="count" orientation="right" allowDecimals={false} tick={{ fontSize: 9.5 }} stroke="var(--text-light)" width={28} />
                    <Tooltip {...chartTooltip} formatter={(v, name) => (name === 'Recharges' ? money(v) : num(v))} />
                    <Line yAxisId="money" type="monotone" dataKey="revenue" name="Recharges" stroke="var(--emerald)" strokeWidth={2.2} dot={dotFor(trendPoints)} isAnimationActive={false} />
                    <Line yAxisId="count" type="monotone" dataKey="consultations" name="Consultations" stroke="var(--indigo)" strokeWidth={1.8} dot={dotFor(trendPoints)} isAnimationActive={false} />
                    <Line yAxisId="count" type="monotone" dataKey="paidConsultations" name="Paid" stroke="var(--maroon)" strokeWidth={1.8} strokeDasharray="4 3" dot={dotFor(trendPoints)} isAnimationActive={false} />
                    <Line yAxisId="count" type="monotone" dataKey="signups" name="Signups" stroke="var(--sky)" strokeWidth={1.8} dot={dotFor(trendPoints)} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </div>

          {/* Where today's signups came from — one bar per channel, today against the
              same hours of yesterday. From the database (acquisition_source). */}
          <div style={PANEL}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
              <h2 style={PANEL_TITLE}>Where signups came from · {period.short}</h2>
              <div style={{ flex: 1 }} />
              {[[curLabel, 'var(--indigo)'], [prevLabel, 'var(--border-dark)']].map(([label, colour]) => (
                <span key={label} style={{
                  fontSize: 9.5, fontWeight: 700, color: 'var(--text-secondary)',
                  display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap',
                }}>
                  <span style={{ width: 7, height: 7, borderRadius: 2, background: colour }} />
                  {label}
                </span>
              ))}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              {channels.error && !channels.data ? (
                <div style={{ fontSize: 11, color: 'var(--crimson)', padding: 8 }}>{channels.error}</div>
              ) : !channelRows.length ? (
                <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: 8 }}>
                  {channels.loading || !channelsFresh ? 'Loading…' : 'No signups in this period.'}
                </div>
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={channelRows} layout="vertical" margin={{ top: 2, right: 26, left: 4, bottom: 0 }} barCategoryGap="18%">
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" horizontal={false} />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 9.5 }} stroke="var(--text-light)" />
                    <YAxis type="category" dataKey="label" tick={{ fontSize: 9.5 }} stroke="var(--text-light)" width={104} interval={0} />
                    <Tooltip {...chartTooltip} formatter={(v, name) => [num(v), name]} />
                    <Bar dataKey="today" name={curLabel} fill="var(--indigo)" radius={[0, 3, 3, 0]} isAnimationActive={false}
                      label={{ position: 'right', fontSize: 9.5, fill: 'var(--text-secondary)' }} />
                    <Bar dataKey="yesterday" name={prevLabel} fill="var(--border-dark)" radius={[0, 3, 3, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
            {otherLine && (
              <div title={otherLine} style={{ fontSize: 9.5, color: 'var(--text-muted)', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Other: {otherLine}
              </div>
            )}
          </div>
        </div>

        {/* ── Queue strip. Counts only — the page behind each one does the work. ── */}
        <div style={{ display: 'flex', alignItems: 'stretch', gap: 8, minWidth: 0, overflow: 'hidden' }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '0 10px',
            background: waiting ? 'var(--amber-bg)' : 'var(--emerald-bg)',
            border: `1px solid ${waiting ? 'var(--amber-border)' : 'var(--emerald-border)'}`,
            borderRadius: 10, whiteSpace: 'nowrap',
          }}>
            <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: 0.4, textTransform: 'uppercase', color: waiting ? 'var(--amber)' : 'var(--emerald)' }}>
              {today.loading ? 'Queues' : waiting ? `${num(waiting)} waiting` : 'All clear'}
            </span>
          </div>
          {queues.map((q) => (
            <Link
              key={q.key}
              to={q.to}
              title={`Open ${q.label}`}
              style={{
                flex: 1, minWidth: 0, textDecoration: 'none',
                background: 'var(--surface)', border: '1px solid var(--border)',
                borderLeft: `3px solid ${q.count ? 'var(--amber)' : 'var(--border-dark)'}`,
                borderRadius: 10, padding: '6px 10px',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
              }}
            >
              <span style={{
                fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                {QUEUE_SHORT[q.key] || q.label}
              </span>
              <span style={{
                fontSize: 17, fontWeight: 800, fontVariantNumeric: 'tabular-nums',
                color: q.ok === false ? 'var(--text-light)' : q.count ? 'var(--amber)' : 'var(--text-light)',
              }}>
                {/* A queue we could not read must never render as a reassuring zero. */}
                {q.ok === false ? '?' : num(q.count)}
              </span>
            </Link>
          ))}
          {/* Google Ads has no live figure in this console yet — reaching the Ads API
              needs a developer token and OAuth, which is its own job. A labelled empty
              slot is honest; a number nobody can trust is not. Acquisition already has
              the other half (which campaign each signup came from). */}
          <Link
            to="/acquisition"
            title="Ad spend is not wired to this console yet — open Acquisition"
            style={{
              flex: '0 0 158px', minWidth: 0, textDecoration: 'none',
              background: 'transparent', border: '1px dashed var(--border-dark)',
              borderRadius: 10, padding: '6px 10px',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
            }}
          >
            <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-light)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              Ad spend
            </span>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-light)', whiteSpace: 'nowrap' }}>not wired</span>
          </Link>
        </div>
      </div>
    </>
  );
}
