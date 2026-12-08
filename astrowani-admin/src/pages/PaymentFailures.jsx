import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, Cell, LabelList,
} from 'recharts';
import client from '../api/client';
import Modal from '../components/Modal';
import { chartTooltip } from '../components/birdEye/shared';
import { customerRows, fmtIst, fmtGap } from '../utils/paymentFailureStory';

/**
 * PAYMENT FAILURES. Every Razorpay payment in the window, why the failed ones failed,
 * and what each customer did next. The "Every way a customer can pay" section at the
 * bottom opens a call list per payment method: name, phone, when it failed, why, and
 * what they did after, so the people behind a failing method can be asked about it.
 *
 * Data: GET /api/admin/payment-failures (astrowani-backend/src/paymentFailureRoutes.js).
 */

const RANGES = [7, 14, 30, 60, 90];
const PAID = 'var(--emerald)';
const FAILED = 'var(--crimson)';
const MID = 'var(--amber)';
const MUTED = 'var(--sky)';
const LINE_COLOURS = ['#e11d48', '#7c3aed', '#f59e0b', '#0ea5e9', '#10b981', '#ec4899'];
const inr = (n) => `₹${Math.round(n || 0).toLocaleString('en-IN')}`;
const n = (v) => (v ?? 0).toLocaleString('en-IN');
const axis = { fontSize: 11, fill: 'var(--text-muted)' };

function ChartCard({ title, sub, height = 260, children }) {
  return (
    <div className="card pf-chart">
      <h3 className="pf-h3">{title}</h3>
      {sub && <p className="pf-sub">{sub}</p>}
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>
      </div>
    </div>
  );
}

// Green at 0% failed, amber around 50%, red at 100%.
function rateColour(rate) {
  const hue = 130 - (130 * Math.min(100, Math.max(0, rate))) / 100;
  return `hsl(${hue} 70% 42%)`;
}

function MethodGrid({ cols, rows, step }) {
  const unit = step === 7 ? 'week' : 'day';
  return (
    <div className="card pf-chart pf-wide">
      <h3 className="pf-h3">Failure % by payment method, {unit} by {unit}</h3>
      <p className="pf-sub">
        Each box: out of every 100 payments with that method that {unit}, how many failed. Green is good, red is bad.
        The small number is how many payments it is based on; faded boxes had fewer than 5, so read them lightly.
      </p>
      <div className="pf-grid-wrap">
        <table className="pf-heat">
          <thead>
            <tr><th>Method</th>{cols.map((c) => <th key={c.label}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(({ m, cells }) => (
              <tr key={m.key}>
                <td className="pf-heat-name">{m.label}<span>{m.failRate}% overall</span></td>
                {cells.map((c, i) => (
                  <td key={cols[i].label}>
                    {c.rate == null ? <span className="pf-heat-empty">–</span> : (
                      <span className="pf-heat-cell" style={{ background: rateColour(c.rate), opacity: c.a < 5 ? 0.45 : 1 }}
                        title={`${m.label}, ${cols[i].label}: ${c.f} of ${c.a} failed`}>
                        <b>{c.rate}%</b><small>{c.f}/{c.a}</small>
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({ label, value, foot, tone }) {
  return (
    <div className="stat">
      <div className="stat-header"><span className="label">{label}</span></div>
      <div className="value" style={tone ? { color: tone } : undefined}>{value}</div>
      {foot && <div className="stat-footer"><span className="muted">{foot}</span></div>}
    </div>
  );
}

export default function PaymentFailures() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openMethod, setOpenMethod] = useState(null);

  const load = useCallback(async (refresh = false) => {
    setLoading(true); setError('');
    try {
      const { data: d } = await client.get('/api/admin/payment-failures', { params: { days, refresh: refresh ? 1 : undefined } });
      setData(d);
    } catch (e) {
      setError(e.response?.data?.message || e.message);
    } finally {
      setLoading(false);
    }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const t = data?.totals || {};
  const byDay = useMemo(() => (data?.byDay || []).map((d) => ({ ...d, label: d.day.slice(5).replace('-', '/') })), [data]);
  const outcome = data?.outcome || {};
  const outcomeBars = [
    { label: 'Paid within 1 hour', value: outcome.paidSoon, colour: PAID },
    { label: 'Paid later (hours or days)', value: outcome.paidLater, colour: MUTED },
    { label: 'Never paid, still used the app', value: outcome.usedApp, colour: MID },
    { label: 'Never paid, did nothing more', value: outcome.nothing, colour: FAILED },
  ];
  const reasons = (data?.byReason || []).map((r) => ({ ...r, notRecovered: r.failed - r.recovered }));
  const methodsUsed = (data?.byMethod || []).filter((m) => m.attempts > 0);
  const hours = (data?.byHour || []).map((h) => ({ ...h, label: `${String(h.hour).padStart(2, '0')}` }));
  const purposes = data?.byPurpose || [];
  const fvr = data?.firstVsReturning || [];
  const allMethods = data?.byMethod || [];
  // One line per payment method on the failures-per-day chart: the methods with
  // the most failures, so it stays readable; the rest are folded together.
  const lineMethods = methodsUsed.filter((m) => m.failed > 0).sort((a, b) => b.failed - a.failed).slice(0, 6);
  const otherKeys = methodsUsed.filter((m) => !lineMethods.includes(m)).map((m) => m.key);
  const methodDays = byDay.map((d) => {
    const row = { label: d.label };
    for (const m of lineMethods) row[m.key] = d.methods?.[m.key]?.failed || 0;
    if (otherKeys.length) row.__other = otherKeys.reduce((s, k) => s + (d.methods?.[k]?.failed || 0), 0);
    return row;
  });
  // Failure % per method as a colour grid: one row per method, one column per
  // week (per day in the 7-day view). A line chart of this was unreadable,
  // because a day with one or two tries swings between 0% and 100%.
  const gridStep = days <= 7 ? 1 : 7;
  const gridCols = [];
  for (let end = byDay.length; end > 0; end -= gridStep) {
    const chunk = byDay.slice(Math.max(0, end - gridStep), end);
    gridCols.unshift({ label: chunk.length > 1 ? `${chunk[0].label}–${chunk[chunk.length - 1].label}` : chunk[0].label, chunk });
  }
  const gridRows = methodsUsed.slice().sort((a, b) => b.attempts - a.attempts).map((m) => ({
    m,
    cells: gridCols.map(({ chunk }) => {
      let a = 0; let f = 0;
      for (const d of chunk) { a += d.methods?.[m.key]?.attempts || 0; f += d.methods?.[m.key]?.failed || 0; }
      return { a, f, rate: a ? Math.round((100 * f) / a) : null };
    }),
  }));

  const methodCard = (m) => {
    const people = (data?.people || []).filter((p) => p.payments.some((x) => x.failed && x.methodKey === m.key)).length;
    return (
      <button key={m.key} type="button" className="pf-method" onClick={() => setOpenMethod({ key: m.key, label: m.label })}
        disabled={!m.failed} title={m.failed ? 'Show the customers whose payment failed here' : 'No failed payments here in this period'}>
        <span className="pf-method-name">{m.label}{m.enabled === false && <span className="pf-tag">not enabled now</span>}</span>
        <span className="pf-method-bar"><span style={{ width: `${m.attempts ? (100 * m.paid) / m.attempts : 0}%`, background: PAID }} /><span style={{ width: `${m.attempts ? (100 * m.failed) / m.attempts : 0}%`, background: FAILED }} /></span>
        <span className="pf-method-nums">
          {m.attempts ? <>{n(m.attempts)} tried · <b style={{ color: 'var(--crimson)' }}>{n(m.failed)} failed ({m.failRate}%)</b></> : 'Not used in this period'}
        </span>
        {m.failed > 0 && <span className="pf-method-cta">{people} customer{people === 1 ? '' : 's'} to call →</span>}
      </button>
    );
  };

  return (
    <div className="pf">
      <div className="page-header">
        <div>
          <h1>Payment Failures</h1>
          <p>Every payment from Razorpay: what failed, why, and what each customer did next.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="tabs-row">
            {RANGES.map((r) => (
              <button key={r} type="button" className={`tab-btn${days === r ? ' active' : ''}`} onClick={() => setDays(r)}>{r} days</button>
            ))}
          </div>
          <button type="button" className="btn ghost sm" onClick={() => load(true)} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
        </div>
      </div>
      {data?.generatedAt && <p className="pf-sub" style={{ marginTop: -14 }}>Updated {fmtIst(data.generatedAt)}{data.cached ? ' (saved copy, under 10 min old)' : ''}. Times are Indian time.</p>}
      {error && <div className="card" style={{ color: 'var(--crimson)', marginBottom: 16 }}>{error}</div>}
      {loading && !data && <div className="card muted">Reading payments from Razorpay… this can take up to 30 seconds for long periods.</div>}

      {data && (
        <>
          <div className="stat-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', marginBottom: 20 }}>
            <Stat label="Payments tried" value={n(t.attempts)} foot={`${n(t.paid)} went through`} />
            <Stat label="Failed" value={n(t.failed)} foot={`${t.failRate}% of all tries`} tone="var(--crimson)" />
            <Stat label="Money not collected" value={inr(t.failedAmount)} foot={`${inr(t.paidAmount)} collected`} />
            <Stat label="Customers hit by a failure" value={n(t.peopleFailed)} foot={`${n(t.firstTime)} were paying for the first time`} />
            <Stat label="Never paid after it" value={n(t.neverPaid)} foot={`${n(t.firstTimeNever)} of them first-time payers`} tone="var(--crimson)" />
            <Stat label="Tried once, then left" value={n(t.triedOnce)} foot="No second try at all" />
            <Stat label="Tried another method" value={n(t.switched)} foot="After the first failure" />
            <Stat label="Uninstalled" value={n(t.uninstalled)} foot="Of those who never paid" />
          </div>

          <div className="pf-grid">
            <ChartCard title="Payments per day" sub="Green: payments that went through. Red: payments that failed.">
              <LineChart data={byDay} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={axis} interval="preserveStartEnd" minTickGap={18} />
                <YAxis tick={axis} allowDecimals={false} />
                <Tooltip {...chartTooltip} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Line type="monotone" dataKey="paid" name="Went through" stroke={PAID} strokeWidth={3} dot={false} />
                <Line type="monotone" dataKey="failed" name="Failed" stroke={FAILED} strokeWidth={3} dot={false} />
              </LineChart>
            </ChartCard>

            <ChartCard title="Failure % per day" sub="Out of every 100 payments that day, how many failed. Lower is better.">
              <LineChart data={byDay} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={axis} interval="preserveStartEnd" minTickGap={18} />
                <YAxis tick={axis} unit="%" domain={[0, 100]} />
                <Tooltip {...chartTooltip} formatter={(v, name, item) => [`${v}% (${item.payload.failed} of ${item.payload.attempts})`, 'Failed']} />
                <Line type="monotone" dataKey="failRate" name="Failed %" stroke={FAILED} strokeWidth={3} dot={false} connectNulls />
              </LineChart>
            </ChartCard>

            <ChartCard title="Failures per day, by payment method" sub="One line per method. Shows which one caused a bad day.">
              <LineChart data={methodDays} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={axis} interval="preserveStartEnd" minTickGap={18} />
                <YAxis tick={axis} allowDecimals={false} />
                <Tooltip {...chartTooltip} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {lineMethods.map((m, i) => (
                  <Line key={m.key} type="monotone" dataKey={m.key} name={m.label} stroke={LINE_COLOURS[i % LINE_COLOURS.length]} strokeWidth={2.5} dot={false} />
                ))}
                {otherKeys.length > 0 && <Line type="monotone" dataKey="__other" name="Other methods" stroke="var(--text-muted)" strokeDasharray="4 3" strokeWidth={1.5} dot={false} />}
              </LineChart>
            </ChartCard>

            <MethodGrid cols={gridCols} rows={gridRows} step={gridStep} />

            <ChartCard title="Payment methods used" sub="Every method someone tried in this period. The % is how many failed." height={Math.max(220, methodsUsed.length * 36)}>
              <BarChart data={methodsUsed} layout="vertical" margin={{ top: 4, right: 40, left: 10, bottom: 0 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} />
                <YAxis type="category" dataKey="label" tick={axis} width={150} />
                <Tooltip {...chartTooltip} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="paid" name="Went through" stackId="m" fill={PAID} />
                <Bar dataKey="failed" name="Failed" stackId="m" fill={FAILED} radius={[0, 4, 4, 0]}>
                  <LabelList dataKey="failRate" position="right" formatter={(v) => `${v}%`} style={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                </Bar>
              </BarChart>
            </ChartCard>

            <ChartCard title="What customers did after their first failure" sub={`${n(t.peopleFailed)} customers, each counted once.`}>
              <BarChart data={outcomeBars} layout="vertical" margin={{ top: 4, right: 40, left: 10, bottom: 0 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} />
                <YAxis type="category" dataKey="label" tick={axis} width={170} />
                <Tooltip {...chartTooltip} />
                <Bar dataKey="value" name="Customers" radius={[0, 4, 4, 0]}>
                  {outcomeBars.map((b) => <Cell key={b.label} fill={b.colour} />)}
                  <LabelList dataKey="value" position="right" style={{ fontSize: 12, fill: 'var(--text-primary)' }} />
                </Bar>
              </BarChart>
            </ChartCard>

            <ChartCard title="Why payments failed" sub="Green: the customer paid later. Red: they never did." height={Math.max(260, reasons.length * 34)}>
              <BarChart data={reasons} layout="vertical" margin={{ top: 4, right: 40, left: 10, bottom: 0 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} />
                <YAxis type="category" dataKey="label" tick={axis} width={230} />
                <Tooltip {...chartTooltip} formatter={(v, name) => [v, name]} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="recovered" name="Paid later" stackId="r" fill={PAID} />
                <Bar dataKey="notRecovered" name="Never paid" stackId="r" fill={FAILED} radius={[0, 4, 4, 0]} />
              </BarChart>
            </ChartCard>

            <ChartCard title="Failure % by hour of the day" sub="Indian time. Which hours payments fail most.">
              <LineChart data={hours} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border)" />
                <XAxis dataKey="label" tick={axis} interval={2} />
                <YAxis tick={axis} unit="%" domain={[0, 100]} />
                <Tooltip {...chartTooltip} formatter={(v, name, item) => [`${v}% (${item.payload.failed} of ${item.payload.attempts})`, 'Failed']} labelFormatter={(l) => `${l}:00`} />
                <Line type="monotone" dataKey="failRate" name="Failed %" stroke={FAILED} strokeWidth={3} dot={false} />
              </LineChart>
            </ChartCard>

            <ChartCard title="First-time payers fail far more" sub="Share of tries that failed." height={200}>
              <BarChart data={fvr} layout="vertical" margin={{ top: 4, right: 50, left: 10, bottom: 0 }}>
                <XAxis type="number" tick={axis} unit="%" domain={[0, 100]} />
                <YAxis type="category" dataKey="label" tick={axis} width={190} />
                <Tooltip {...chartTooltip} formatter={(v, name, item) => [`${v}% (${item.payload.failed} of ${item.payload.attempts})`, 'Failed']} />
                <Bar dataKey="failRate" name="Failed %" radius={[0, 4, 4, 0]}>
                  {fvr.map((g) => <Cell key={g.key} fill={g.key === 'first' ? FAILED : MID} />)}
                  <LabelList dataKey="failRate" position="right" formatter={(v) => `${v}%`} style={{ fontSize: 12, fill: 'var(--text-primary)' }} />
                </Bar>
              </BarChart>
            </ChartCard>

            <ChartCard title="What they were paying for" sub="Where in the app the payment started." height={Math.max(200, purposes.length * 38)}>
              <BarChart data={purposes} layout="vertical" margin={{ top: 4, right: 40, left: 10, bottom: 0 }}>
                <XAxis type="number" tick={axis} allowDecimals={false} />
                <YAxis type="category" dataKey="label" tick={axis} width={190} />
                <Tooltip {...chartTooltip} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="paid" name="Went through" stackId="p" fill={PAID} />
                <Bar dataKey="failed" name="Failed" stackId="p" fill={FAILED} radius={[0, 4, 4, 0]}>
                  <LabelList dataKey="failRate" position="right" formatter={(v) => `${v}%`} style={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                </Bar>
              </BarChart>
            </ChartCard>
          </div>

          <div className="card" style={{ marginTop: 20 }}>
            <h3 className="pf-h3">Every way a customer can pay</h3>
            <p className="pf-sub">All payment methods switched on in Razorpay, plus any other method someone used. Click one to see each customer whose payment failed there, with their phone number, the time it failed, why, and what they did next.</p>
            <div className="pf-methods">
              <button type="button" className="pf-method pf-method-all" onClick={() => setOpenMethod({ key: null, label: 'All methods' })} disabled={!t.failed}>
                <span className="pf-method-name">All methods</span>
                <span className="pf-method-nums">{n(t.attempts)} tried · <b style={{ color: 'var(--crimson)' }}>{n(t.failed)} failed ({t.failRate}%)</b></span>
                <span className="pf-method-cta">{n(t.peopleFailed)} customers to call →</span>
              </button>
              {['UPI', 'Wallet', 'Card', 'Net banking', 'Pay Later', 'EMI'].flatMap((g) => allMethods.filter((m) => (m.group || m.label) === g))
                .concat(allMethods.filter((m) => !['UPI', 'Wallet', 'Card', 'Net banking', 'Pay Later', 'EMI'].includes(m.group || m.label)))
                .map(methodCard)}
            </div>
          </div>
          {data.truncated && <p className="pf-sub" style={{ color: 'var(--crimson)' }}>Only the most recent 8,000 payments were read; choose a shorter period for complete numbers.</p>}
        </>
      )}

      {openMethod && data && (
        <CallList method={openMethod} people={data.people} onClose={() => setOpenMethod(null)} />
      )}
    </div>
  );
}

function CallList({ method, people, onClose }) {
  const [q, setQ] = useState('');
  const [show, setShow] = useState('all');
  const [open, setOpen] = useState(null);
  const [copied, setCopied] = useState('');
  const rows = useMemo(() => customerRows(people, method.key), [people, method.key]);
  const shown = rows.filter((r) => {
    if (show === 'never' && r.story.paid) return false;
    if (show === 'paid' && !r.story.paid) return false;
    if (show === 'first' && !r.firstTime) return false;
    if (!q.trim()) return true;
    const s = q.trim().toLowerCase();
    return [r.person.name, r.person.phone, r.story.firstFailure.reason, r.story.outcome].join(' ').toLowerCase().includes(s);
  });
  const neverPaid = rows.filter((r) => !r.story.paid).length;

  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); setCopied(text); setTimeout(() => setCopied(''), 1500); } catch { /* clipboard blocked */ }
  };

  const exportCsv = () => {
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = ['Name', 'Phone', 'First failed at (IST)', 'Failed tries here', 'Last failed at (IST)', 'Amount', 'Reason', 'Paying for', 'First-time payer', 'Payments after', 'Result', 'In the app after', 'Now'];
    const lines = shown.map((r) => [
      r.person.name, r.person.phone, fmtIst(r.story.firstFailure.at), r.story.failuresOnMethod.length, fmtIst(r.lastFailureAt),
      r.story.firstFailure.amount, r.story.firstFailure.reason, r.story.firstFailure.purpose, r.firstTime ? 'Yes' : 'No',
      r.story.stepsText, r.story.outcome, r.app.text, r.now.text,
    ].map(esc).join(','));
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `payment-failures-${(method.label || 'all').replace(/\W+/g, '-').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
  };

  return (
    <Modal title={`${method.label}: customers whose payment failed`} onClose={onClose} className="modal-xl">
      <p className="pf-sub" style={{ marginTop: -6 }}>
        {rows.length} customers · {neverPaid} never paid. "After the failure" starts from their first failed try {method.key ? `with ${method.label}` : ''}. Click a row for every payment they tried.
      </p>
      <div className="pf-toolbar">
        <input className="pf-search" type="search" placeholder="Search name, phone, reason" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="tabs-row">
          {[['all', 'Everyone'], ['never', 'Never paid'], ['paid', 'Paid later'], ['first', 'First-time payers']].map(([k, l]) => (
            <button key={k} type="button" className={`tab-btn${show === k ? ' active' : ''}`} onClick={() => setShow(k)}>{l}</button>
          ))}
        </div>
        <button type="button" className="btn ghost sm" onClick={exportCsv} disabled={!shown.length}>Download CSV</button>
      </div>
      <div className="table-wrap pf-table">
        <table>
          <thead>
            <tr>
              <th>Customer</th><th>Phone</th><th>Failed at</th><th>Amount</th><th>Why it failed</th><th>Payments after</th><th>In the app after</th><th>Now</th>
            </tr>
          </thead>
          <tbody>
            {!shown.length && <tr><td colSpan={8} className="empty">No customers match.</td></tr>}
            {shown.map((r) => {
              const id = r.person.key;
              const f = r.story.firstFailure;
              const extra = r.story.failuresOnMethod.length - 1;
              return [
                <tr key={id} className="pf-row" onClick={() => setOpen(open === id ? null : id)}>
                  <td>
                    <b>{r.person.name || 'Unknown'}</b>
                    <div className="muted pf-small">{r.firstTime ? 'First-time payer' : 'Had paid before'}{r.person.signupAt ? ` · joined ${fmtIst(r.person.signupAt, false)}` : ''}</div>
                  </td>
                  <td className="pf-nowrap" onClick={(e) => e.stopPropagation()}>
                    {r.person.phone ? (
                      <>
                        <a href={`tel:+91${r.person.phone}`}>{r.person.phone}</a>{' '}
                        <button type="button" className="btn ghost sm pf-copy" onClick={() => copy(r.person.phone)}>{copied === r.person.phone ? 'Copied' : 'Copy'}</button>
                      </>
                    ) : '—'}
                  </td>
                  <td className="pf-nowrap">
                    {fmtIst(f.at)}
                    {extra > 0 && <div className="muted pf-small">+{extra} more failed {extra === 1 ? 'try' : 'tries'}, last {fmtIst(r.lastFailureAt)}</div>}
                  </td>
                  <td className="pf-nowrap">₹{f.amount}<div className="muted pf-small">{f.purpose}</div></td>
                  <td>{f.reason}{!method.key && <div className="muted pf-small">{f.methodLabel}</div>}</td>
                  <td>
                    <span className={`pf-pill ${r.story.paid ? 'ok' : 'bad'}`}>{r.story.outcome}</span>
                    <div className="muted pf-small">{r.story.stepsText}</div>
                  </td>
                  <td>{r.app.text}</td>
                  <td className={r.now.gone ? 'pf-gone' : ''}>{r.now.text}</td>
                </tr>,
                open === id && (
                  <tr key={`${id}-t`} className="pf-timeline-row">
                    <td colSpan={8}>
                      <Timeline person={r.person} />
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      <div className="actions" style={{ marginTop: 14 }}>
        <button type="button" className="btn secondary" onClick={onClose}>Close</button>
      </div>
    </Modal>
  );
}

const KIND = {
  paid_chat: 'Paid chat', paid_call: 'Paid call', paid_video: 'Paid video call', free_session: 'Free consultation',
  free_call: 'Free call attempt', free_ai_chat: 'Used the free AI chat', chat_request: 'Sent a chat request', call_request: 'Sent a call request',
};

function Timeline({ person }) {
  const events = [
    ...person.payments.map((p) => ({ at: p.at, pay: p })),
    ...(person.activity || []).map((a) => ({ at: a.at, act: a })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  let prev = null;
  return (
    <ol className="pf-timeline">
      {events.map((e, i) => {
        const gap = prev ? new Date(e.at) - new Date(prev) : 0;
        prev = e.at;
        return (
          <li key={i}>
            <span className="pf-t-time">{fmtIst(e.at)}{i > 0 && <span className="muted"> · {fmtGap(gap)} later</span>}</span>
            {e.pay ? (
              <span className={e.pay.paid ? 'pf-t-ok' : e.pay.failed ? 'pf-t-bad' : ''}>
                {e.pay.paid ? 'Paid' : e.pay.failed ? 'Failed' : e.pay.status} ₹{e.pay.amount} by {e.pay.methodLabel}
                {e.pay.failed && <> — {e.pay.reason}{e.pay.razorpayReason ? <span className="muted"> (Razorpay: {e.pay.razorpayReason})</span> : null}</>}
                <span className="muted"> · {e.pay.purpose}</span>
              </span>
            ) : (
              <span>{KIND[e.act.kind] || e.act.kind}</span>
            )}
          </li>
        );
      })}
      {person.removedAt && <li><span className="pf-t-time">{fmtIst(person.removedAt)}</span><span className="pf-t-bad">Uninstalled the app</span></li>}
    </ol>
  );
}
