import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import client from '../api/client';
import { ChipGroup, DateRangeChips, EMPTY_RANGE, SortableTh, inRange, sortRows } from '../components/filters';

// The customer referral programme: who referred whom, how far each friend got, and the
// reward money that really left (read from the wallet ledger, not from a status flag).
// Backend: astrowani-backend/src/referrals.js. Puja referral gifts are separate and live
// on the Puja Bookings page.

const STAGES = {
  joined: { label: 'Signed up only', badge: 'gray', help: 'No session yet' },
  free_only: { label: 'Free session only', badge: 'blue', help: 'Reward starts at the first paid session' },
  missed: { label: 'Paid, no reward sent', badge: 'red', help: 'The friend has paid for a session but the reward never went out' },
  blocked: { label: 'Blocked: same phone', badge: 'amber', help: 'Both accounts have been used on one phone, so no reward is paid' },
  rewarded: { label: 'Reward sent', badge: 'green', help: 'Money is in the referrer\'s wallet' },
};
const OUTCOMES = {
  applied: { label: 'Accepted', badge: 'green' },
  linked_by_admin: { label: 'Linked by admin', badge: 'blue' },
  INVALID_CODE: { label: 'No such code', badge: 'red' },
  OWN_CODE: { label: 'Their own code', badge: 'amber' },
  TOO_LATE: { label: 'Over 24 hours after signup', badge: 'amber' },
  ALREADY_REFERRED: { label: 'Already referred', badge: 'gray' },
};
const VIEWS = [
  { key: 'list', label: 'All referrals' },
  { key: 'top', label: 'Top referrers' },
  { key: 'codes', label: 'Codes typed at signup' },
];
const PAGE = 100;

const money = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`;
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-');
const total = (rows, key) => rows.reduce((t, r) => t + r[key], 0);
const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '-');

function downloadCsv(name, headers, rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    // Names are typed by customers; a leading = + - @ would run as a formula in Excel.
    if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const blob = new Blob(['\ufeff' + [headers, ...rows].map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `astrowani-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

const Person = ({ p }) => (
  <>
    <div style={{ fontWeight: 600 }}>{p.deleted ? 'Deleted account' : p.name || 'No name'}</div>
    <div className="muted" style={{ fontSize: 12 }}>{p.mobile}</div>
  </>
);

const Stat = ({ label, value, foot, alert }) => (
  <div className="stat">
    <div className="label">{label}</div>
    <div className="value" style={alert ? { color: 'var(--red, #c0392b)' } : undefined}>{value}</div>
    <div className="stat-footer">{foot}</div>
  </div>
);

/** One bar per day (or per month once the span is long). Empty periods are kept. */
function trend(rows) {
  if (!rows.length) return [];
  const days = rows.map((r) => new Date(r.createdAt));
  const first = new Date(Math.min(...days));
  const last = new Date(Math.max(...days));
  const monthly = (last - first) / 86400000 > 92;
  const start = (d) => new Date(d.getFullYear(), d.getMonth(), monthly ? 1 : d.getDate());
  const out = new Map();
  for (let d = start(first); d <= last;) {
    out.set(d.getTime(), {
      label: d.toLocaleDateString('en-IN', monthly ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' }),
      referrals: 0,
    });
    d = new Date(d.getFullYear(), d.getMonth() + (monthly ? 1 : 0), d.getDate() + (monthly ? 0 : 1));
  }
  days.forEach((d) => { out.get(start(d).getTime()).referrals += 1; });
  return [...out.values()];
}

function LinkMissed({ rewardAmount, onLinked }) {
  const [referrerMobile, setReferrer] = useState('');
  const [friendMobile, setFriend] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    if (!window.confirm(`Record that ${referrerMobile} referred ${friendMobile}?\n\nNo money is sent now. ₹${rewardAmount} will be paid after the friend's next paid session.`)) return;
    setBusy(true);
    setNote(null);
    try {
      const { data } = await client.post('/api/admin/referrals/link', { referrerMobile, friendMobile });
      setNote({ ok: true, text: data.message });
      setReferrer('');
      setFriend('');
      onLinked();
    } catch (err) {
      setNote({ ok: false, text: err.response?.data?.message || 'Could not link them. Please try again.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" style={{ marginBottom: 16 }} onSubmit={submit}>
      <h3 style={{ marginTop: 0 }}>Link a missed referral</h3>
      <p className="muted" style={{ marginTop: -6 }}>
        For a friend whose code did not work at signup. This sends no money now: the reward goes out after the friend&apos;s next paid session.
      </p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ margin: 0 }}>Who shared the code
          <input type="text" value={referrerMobile} onChange={(e) => setReferrer(e.target.value)} inputMode="tel" placeholder="Mobile number" required />
        </label>
        <label className="field" style={{ margin: 0 }}>Friend who joined
          <input type="text" value={friendMobile} onChange={(e) => setFriend(e.target.value)} inputMode="tel" placeholder="Mobile number" required />
        </label>
        <button className="btn" disabled={busy}>{busy ? 'Linking…' : 'Link referral'}</button>
      </div>
      {note && <div style={{ marginTop: 10, color: note.ok ? 'var(--emerald)' : 'var(--red, #c0392b)' }}>{note.text}</div>}
    </form>
  );
}

export default function Referrals() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState('list');
  const [date, setDate] = useState('all');
  const [range, setRange] = useState(EMPTY_RANGE);
  const [stage, setStage] = useState('all');
  const [outcome, setOutcome] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState({ key: 'createdAt', dir: 'desc' });
  const [topSort, setTopSort] = useState({ key: 'referred', dir: 'desc' });
  const [shown, setShown] = useState(PAGE);
  const [linking, setLinking] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    client.get('/api/admin/referrals')
      .then((r) => { setData(r.data); setError(''); })
      .catch((e) => setError(e.response?.data?.message || 'Could not load referrals.'))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  useEffect(() => setShown(PAGE), [view, date, range, stage, outcome, search]);

  const needle = search.trim().toLowerCase();
  const matches = useCallback((...values) => !needle || values.some((v) => String(v || '').toLowerCase().includes(needle)), [needle]);

  // Tiles, chart and tables all start from the same rows, so they always agree.
  const inPeriod = useMemo(
    () => (data?.rows || []).filter((r) => inRange(r.createdAt, date, range)
      && matches(r.code, r.referrer.name, r.referrer.mobile, r.friend.name, r.friend.mobile)),
    [data, date, range, matches],
  );
  const stageCounts = useMemo(() => {
    const c = { all: inPeriod.length };
    Object.keys(STAGES).forEach((k) => { c[k] = inPeriod.filter((r) => r.stage === k).length; });
    return c;
  }, [inPeriod]);
  const rows = useMemo(() => sortRows(
    inPeriod.filter((r) => stage === 'all' || r.stage === stage),
    sort,
    {
      createdAt: (r) => new Date(r.createdAt).getTime(),
      referrer: (r) => r.referrer.name,
      friend: (r) => r.friend.name,
      friendSpent: (r) => r.friendSpent,
      paidAmount: (r) => r.paidAmount,
    },
  ), [inPeriod, stage, sort]);
  const top = useMemo(() => {
    const by = new Map();
    inPeriod.forEach((r) => {
      const t = by.get(r.referrer.id) || { person: r.referrer, referred: 0, paying: 0, sent: 0, spent: 0, same: 0 };
      t.referred += 1;
      t.paying += r.paidSessions > 0 ? 1 : 0;
      t.sent += r.paidAmount;
      t.spent += r.friendSpent;
      t.same += r.sameDevice ? 1 : 0;
      by.set(r.referrer.id, t);
    });
    return sortRows([...by.values()], topSort, {
      name: (t) => t.person.name, referred: (t) => t.referred, paying: (t) => t.paying, sent: (t) => t.sent, spent: (t) => t.spent,
    });
  }, [inPeriod, topSort]);
  const codesInPeriod = useMemo(
    () => (data?.attempts || []).filter((a) => inRange(a.at, date, range) && matches(a.text, a.customer.name, a.customer.mobile)),
    [data, date, range, matches],
  );
  const codes = codesInPeriod.filter((a) => outcome === 'all' || a.outcome === outcome);
  const chart = useMemo(() => trend(inPeriod), [inPeriod]);

  if (!data) {
    return error
      ? <div className="card">{error} <button className="btn sm" onClick={load}>Try again</button></div>
      : <div className="muted">Loading…</div>;
  }

  const paying = inPeriod.filter((r) => r.paidSessions > 0).length;
  const hadSession = inPeriod.filter((r) => r.sessions > 0).length;
  const rewarded = inPeriod.filter((r) => r.paidAmount > 0).length;
  const waiting = inPeriod.filter((r) => r.stage !== 'rewarded' && r.stage !== 'blocked');

  const exportCsv = () => {
    if (view === 'top') {
      downloadCsv('top-referrers', ['Name', 'Mobile', 'Code', 'Friends referred', 'Friends who paid', 'Reward sent', 'Friends spent', 'Same phone'],
        top.map((t) => [t.person.name, t.person.mobile, t.person.code, t.referred, t.paying, t.sent, t.spent, t.same]));
    } else if (view === 'codes') {
      downloadCsv('referral-codes-typed', ['When', 'Customer', 'Mobile', 'Typed', 'Result'],
        codes.map((a) => [a.at, a.customer.name, a.customer.mobile, a.text, OUTCOMES[a.outcome]?.label || a.outcome]));
    } else {
      downloadCsv('referrals', ['Referred on', 'Code', 'Referrer', 'Referrer mobile', 'Friend', 'Friend mobile', 'Status', 'Sessions', 'Paid sessions', 'Friend recharged', 'Friend spent', 'Reward', 'Reward sent', 'Sent on', 'Same phone'],
        rows.map((r) => [r.createdAt, r.code, r.referrer.name, r.referrer.mobile, r.friend.name, r.friend.mobile, STAGES[r.stage].label, r.sessions, r.paidSessions, r.friendRecharged, r.friendSpent, r.rewardAmount, r.paidAmount, r.paidAt || '', r.sameDevice ? 'Yes' : 'No']));
    }
  };
  const list = { list: rows, top, codes }[view];
  const more = list.length > shown && (
    <button className="btn ghost" style={{ marginTop: 12 }} onClick={() => setShown((n) => n + PAGE)}>
      Show more ({list.length - shown} left)
    </button>
  );
  const th = (label, key, numeric) => <SortableTh label={label} sortKey={key} sort={sort} setSort={setSort} numeric={numeric} />;
  const topTh = (label, key, numeric) => <SortableTh label={label} sortKey={key} sort={topSort} setSort={setTopSort} numeric={numeric} />;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <h1 className="page-title">Referrals</h1>
        <div className="btn-group">
          <button className="btn ghost sm" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <button className="btn ghost sm" onClick={exportCsv} disabled={!list.length}>Export CSV</button>
          <button className="btn sm" onClick={() => setLinking((v) => !v)}>{linking ? 'Close' : 'Link a missed referral'}</button>
        </div>
      </div>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16 }}>
        New referrals earn <b>{money(data.rewardAmount)}</b>, paid to the person who shared the code after their friend&apos;s first paid session. Free calls do not count, and neither do two accounts used on the same phone.
      </p>
      {error && <div className="card" style={{ marginBottom: 12, color: 'var(--red, #c0392b)' }}>{error}</div>}
      {linking && <LinkMissed rewardAmount={data.rewardAmount} onLinked={load} />}

      <div className="card" style={{ marginBottom: 16, display: 'grid', gap: 12 }}>
        <DateRangeChips value={date} onChange={setDate} range={range} onRangeChange={setRange} />
        <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, mobile or code" aria-label="Search referrals" />
      </div>

      <div className="stat-grid">
        <Stat label="Referrals" value={inPeriod.length} foot={`from ${top.length} customer${top.length === 1 ? '' : 's'}`} />
        <Stat label="Friends who paid" value={paying} foot={`${percent(paying, inPeriod.length)} of referrals; ${hadSession} had any session`} />
        <Stat label="Reward money sent" value={money(total(inPeriod, 'paidAmount'))} foot={`${rewarded} reward${rewarded === 1 ? '' : 's'} paid to wallets`} />
        <Stat label="Could still be paid" value={money(total(waiting, 'rewardAmount'))} foot={`if all ${waiting.length} waiting friends pay`} />
        <Stat label="Paid, no reward sent" value={stageCounts.missed} alert={stageCounts.missed > 0} foot="Goes out after the friend's next paid session" />
        <Stat label="Friends spent" value={money(total(inPeriod, 'friendSpent'))} foot={`on sessions; recharged ${money(total(inPeriod, 'friendRecharged'))}`} />
      </div>

      {chart.length > 1 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3 style={{ marginTop: 0 }}>Referrals over time</h3>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={chart} margin={{ left: -20, right: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} tickLine={false} minTickGap={24} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
              <Tooltip cursor={{ fill: 'var(--surface-muted)' }} contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8 }} />
              <Bar dataKey="referrals" name="Referrals" fill="var(--maroon)" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
        <ChipGroup options={VIEWS} value={view} onChange={setView} />
      </div>

      {view === 'list' && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
            <ChipGroup
              label="Status"
              value={stage}
              onChange={setStage}
              counts={stageCounts}
              options={[
                { key: 'all', label: 'All' },
                ...Object.entries(STAGES).map(([key, s]) => ({ key, label: s.label, title: s.help })),
              ]}
            />
          </div>
          <div className="table-wrap" style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr>{th('Referred on', 'createdAt', true)}{th('Shared by', 'referrer')}{th('Friend', 'friend')}<th>Status</th><th>Sessions</th>{th('Friend spent', 'friendSpent', true)}{th('Reward', 'paidAmount', true)}</tr></thead>
              <tbody>
                {!rows.length && <tr><td colSpan={7} className="empty">No referrals match these filters.</td></tr>}
                {rows.slice(0, shown).map((r) => (
                  <tr key={r.id}>
                    <td>{when(r.createdAt)}<div className="muted" style={{ fontSize: 12 }}>Code {r.code}</div></td>
                    <td><Person p={r.referrer} /></td>
                    <td><Person p={r.friend} /></td>
                    <td>
                      <span className={`badge ${STAGES[r.stage].badge}`} style={{ whiteSpace: 'nowrap' }} title={STAGES[r.stage].help}>{STAGES[r.stage].label}</span>
                      {r.sameDevice && r.stage !== 'blocked' && <div style={{ marginTop: 4 }}><span className="badge amber" style={{ whiteSpace: 'nowrap' }} title="Both accounts have been signed in on one phone, so it may be one person">Same phone</span></div>}
                    </td>
                    <td>{r.sessions}<div className="muted" style={{ fontSize: 12 }}>{r.paidSessions} paid</div></td>
                    <td>{money(r.friendSpent)}<div className="muted" style={{ fontSize: 12 }}>recharged {money(r.friendRecharged)}</div></td>
                    <td>
                      {r.paidAmount > 0
                        ? <><b>{money(r.paidAmount)} sent</b><div className="muted" style={{ fontSize: 12 }}>{when(r.paidAt)}</div></>
                        : <span className="muted">{r.stage === 'blocked' ? 'No reward' : `${money(r.rewardAmount)} not sent`}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {view === 'top' && (
        <div className="table-wrap" style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr>{topTh('Customer', 'name')}<th>Code</th>{topTh('Friends referred', 'referred', true)}{topTh('Friends who paid', 'paying', true)}{topTh('Reward sent', 'sent', true)}{topTh('Friends spent', 'spent', true)}<th>Same phone</th></tr></thead>
            <tbody>
              {!top.length && <tr><td colSpan={7} className="empty">No referrals match these filters.</td></tr>}
              {top.slice(0, shown).map((t) => (
                <tr key={t.person.id}>
                  <td><Person p={t.person} /></td>
                  <td>{t.person.code}</td>
                  <td>{t.referred}</td>
                  <td>{t.paying}</td>
                  <td>{money(t.sent)}</td>
                  <td>{money(t.spent)}</td>
                  <td>{t.same ? <span className="badge amber">{t.same}</span> : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {view === 'codes' && (
        <>
          <p className="muted">What new customers typed in the referral box, latest 300. Failed codes from before this screen existed were not kept.</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
            <ChipGroup label="Result" value={outcome} onChange={setOutcome} options={[{ key: 'all', label: 'All' }, ...Object.entries(OUTCOMES).map(([key, o]) => ({ key, label: o.label }))]} />
          </div>
          <div className="table-wrap" style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr><th>When</th><th>Customer</th><th>What they typed</th><th>Result</th></tr></thead>
              <tbody>
                {!codes.length && <tr><td colSpan={4} className="empty">No codes recorded for these filters.</td></tr>}
                {codes.slice(0, shown).map((a) => (
                  <tr key={a.id}>
                    <td>{when(a.at)}</td>
                    <td><Person p={a.customer} /></td>
                    <td style={{ wordBreak: 'break-word' }}>{a.text}</td>
                    <td><span className={`badge ${OUTCOMES[a.outcome]?.badge || 'gray'}`}>{OUTCOMES[a.outcome]?.label || a.outcome}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {more}
    </div>
  );
}
