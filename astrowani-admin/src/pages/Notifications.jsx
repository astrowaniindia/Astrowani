import { useCallback, useEffect, useMemo, useState } from 'react';
import client from '../api/client';
import NotificationHistory from '../components/NotificationHistory';
import ImageField from '../components/ImageField';
// Everything below the classic form is the Notification Center's own code, reused, so
// the two pages can never disagree about what a filter or a destination means.
import {
  CATEGORIES, FILTER_GROUPS, DEEP_LINKS, SUPPRESSION_LABELS,
  PhonePreview, CopyFields, Campaigns, Automations, Templates, Reach,
} from './NotificationCenter';

// The classic form stays exactly as it was. Every Notification Center feature sits
// under it in a closed section with a plain name. While none of them is used, the send
// goes through the classic path unchanged; the moment one is, it goes through the
// campaign sender, which is the only one that can schedule, translate, filter or test.
const EMPTY_EXTRA = { title_hi: '', body_hi: '', image_url: '', deep_link: '' };

const TYPE_WORDS = {
  promotional: 'Offer or marketing',
  engagement: 'Reminder or horoscope',
  transactional: 'Order or session update',
};

const TOOLS = [
  { key: 'campaigns', label: '📅 Scheduled & sent campaigns' },
  { key: 'automations', label: '🤖 Automatic messages' },
  { key: 'templates', label: '💾 Saved messages' },
  { key: 'reach', label: '📊 Who can be reached & daily limits' },
];

function Option({ icon, title, hint, on, children }) {
  return (
    <details style={{ border: '1px solid rgba(127,127,127,.3)', borderRadius: 8, marginBottom: 8 }}>
      <summary style={{ cursor: 'pointer', padding: '10px 12px', fontWeight: 600, fontSize: 14, listStyle: 'none', display: 'flex', alignItems: 'center', gap: 8 }}>
        <span>{icon}</span>
        <span style={{ flex: 1 }}>
          {title}
          {hint && <span className="muted" style={{ fontWeight: 400, fontSize: 12.5 }}> · {hint}</span>}
        </span>
        {on && <span style={{ fontSize: 11.5, fontWeight: 700, color: '#16a34a', background: 'rgba(22,163,74,.12)', border: '1px solid rgba(22,163,74,.4)', borderRadius: 999, padding: '1px 8px' }}>ON</span>}
        <span className="muted" style={{ fontSize: 12 }}>▾</span>
      </summary>
      <div style={{ padding: '4px 12px 12px' }}>{children}</div>
    </details>
  );
}

const AUDIENCES = [
  { value: 'all_customers', label: 'All Customers' },
  { value: 'all_astrologers', label: 'All Astrologers' },
  { value: 'customer', label: 'Specific Customer' },
  { value: 'astrologer', label: 'Specific Astrologer' },
];

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
// Firebase's reasons, in words. Uninstalled phones are taken off the list the moment
// they are refused, so the same ones are not tried again next time.
const FAIL_LABEL = {
  'registration-token-not-registered': 'app uninstalled (removed from list)',
  'invalid-registration-token': 'broken token (removed from list)',
  'invalid-argument': 'broken token',
  'message-rate-exceeded': 'too many at once',
  'internal-error': 'Firebase error',
  'server-unavailable': 'Firebase busy',
  unavailable: 'Firebase busy',
};

function personLabel(p, isAstrologer) {
  const name = isAstrologer
    ? `${p.first_name || ''} ${p.last_name || ''}`.trim() || 'Astrologer'
    : (p.name || 'Customer');
  const phone = p.phone_number || p.mobile || '—';
  return `${name} (${phone})`;
}

export default function Notifications() {
  const [audience, setAudience] = useState('all_customers');
  // Acquisition-group targeting for an untargeted CUSTOMER broadcast. Empty = everyone,
  // which is the default and the behaviour this page has always had.
  const [segments, setSegments] = useState([]);
  const [allSegments, setAllSegments] = useState([]);
  const [reach, setReach] = useState(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const [customers, setCustomers] = useState([]);
  const [astrologers, setAstrologers] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [personFilter, setPersonFilter] = useState('');

  // ── the optional extras (all off until somebody opens one and uses it) ──
  const [extra, setExtra] = useState(EMPTY_EXTRA);
  const [variants, setVariants] = useState([]);
  const [filters, setFilters] = useState({});
  const [category, setCategory] = useState('promotional');
  const [when, setWhen] = useState('now');
  const [scheduledAt, setScheduledAt] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [respectQuiet, setRespectQuiet] = useState(true);
  const [respectCap, setRespectCap] = useState(true);
  const [templates, setTemplates] = useState([]);
  const [advPreview, setAdvPreview] = useState(null);
  const [tool, setTool] = useState(null);
  const [campaignTick, setCampaignTick] = useState(0);

  const loadTemplates = useCallback(() => {
    client.get('/api/admin/notifications/templates')
      .then(({ data }) => setTemplates(data.data || []))
      .catch(() => setTemplates([]));
  }, []);
  useEffect(loadTemplates, [loadTemplates]);

  const isPersonal = audience === 'customer' || audience === 'astrologer';
  const filterCount = Object.keys(filters).length;
  const hindiOn = !!(extra.title_hi.trim() || extra.body_hi.trim());
  const limitsChanged = !respectQuiet || !respectCap;
  // Any extra in use sends through the campaign sender instead of the classic one.
  const advanced = hindiOn || !!extra.image_url || !!extra.deep_link || variants.length > 0
    || (!isPersonal && filterCount > 0) || category !== 'promotional' || when !== 'now'
    || !!expiresAt || limitsChanged;

  const setFilter = (key, raw, type) => {
    setFilters((cur) => {
      const next = { ...cur };
      if (type === 'bool') { if (raw) next[key] = true; else delete next[key]; }
      else if (raw === '' || raw == null) delete next[key];
      else next[key] = type === 'num' ? Number(raw) : raw;
      return next;
    });
  };
  // Only customers carry an acquisition source; astrologers never do.
  const canSegment = audience === 'all_customers';

  useEffect(() => {
    client.get('/api/admin/audience/rules')
      .then(({ data }) => setAllSegments(data.rules?.segments || data.defaultSegments || []))
      .catch(() => setAllSegments([]));
  }, []);

  // Reach is computed by the SAME builder the send uses, so the number shown is the
  // number that gets hit.
  useEffect(() => {
    if (isPersonal) { setReach(null); return; }
    let alive = true;
    client.post('/api/admin/notifications/preview', { audience, segments: canSegment ? segments : [] })
      .then(({ data }) => { if (alive) setReach(data); })
      .catch(() => { if (alive) setReach(null); });
    return () => { alive = false; };
  }, [audience, segments, isPersonal, canSegment]);

  // With extras on, the campaign sender decides who gets it (filters, quiet hours, the
  // daily limit), so its own preview is the honest number.
  useEffect(() => {
    if (!advanced) { setAdvPreview(null); return undefined; }
    const t = setTimeout(() => {
      client.post('/api/admin/notifications/audience-preview', {
        audience,
        targetIds: isPersonal ? selectedIds : undefined,
        filters: isPersonal ? {} : filters,
        segments: canSegment && segments.length ? segments : undefined,
        category,
        respectQuietHours: respectQuiet,
        respectFrequencyCap: respectCap,
      }).then(({ data }) => setAdvPreview(data)).catch(() => setAdvPreview(null));
    }, 450);
    return () => clearTimeout(t);
  }, [advanced, audience, filters, segments, category, respectQuiet, respectCap, isPersonal, selectedIds, canSegment]);
  const isAstrologer = audience === 'astrologer';
  const people = isAstrologer ? astrologers : customers;

  // The list itself lives in NotificationHistory; bumping this refreshes it after a send.
  const [historyTick, setHistoryTick] = useState(0);
  const loadHistory = () => setHistoryTick((n) => n + 1);

  useEffect(() => {
    if (audience === 'customer' && customers.length === 0) {
      client.get('/api/admin/customers').then(({ data }) => setCustomers(data.data || []));
    }
    if (audience === 'astrologer' && astrologers.length === 0) {
      client.get('/api/admin/astrologers').then(({ data }) => setAstrologers(data.data || []));
    }
    setSelectedIds([]);
    setPersonFilter('');
  }, [audience]);

  const filteredPeople = useMemo(() => {
    const q = personFilter.trim().toLowerCase();
    if (!q) return people;
    return people.filter((p) => personLabel(p, isAstrologer).toLowerCase().includes(q));
  }, [isAstrologer, people, personFilter]);

  const toggleSelect = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectedPeople = useMemo(
    () => selectedIds.map((id) => people.find((p) => p.id === id)).filter(Boolean),
    [selectedIds, people],
  );

  const send = async () => {
    if (!title.trim() || !body.trim()) {
      setError('Title and message are both required.');
      return;
    }
    if (isPersonal && selectedIds.length === 0) {
      setError('Pick at least one person to send this to.');
      return;
    }
    if (advanced && when === 'schedule' && !scheduledAt) {
      setError('Pick the date and time to send it.');
      return;
    }
    setError('');
    setResult(null);
    setSending(true);
    if (advanced) {
      try {
        const { data } = await client.post('/api/admin/notifications/campaigns', {
          mode: when,
          name: title.slice(0, 60),
          category,
          audience,
          target_ids: isPersonal ? selectedIds : undefined,
          filters: isPersonal ? {} : filters,
          segments: canSegment && segments.length ? segments : undefined,
          title,
          body,
          ...extra,
          variants: variants.length ? variants : undefined,
          scheduled_at: when === 'schedule' ? new Date(scheduledAt).toISOString() : undefined,
          expires_at: expiresAt ? new Date(expiresAt).toISOString() : undefined,
          respect_quiet_hours: respectQuiet,
          respect_frequency_cap: respectCap,
        });
        setResult({ advanced: true, mode: when, ...data });
        if (when !== 'draft') {
          setTitle(''); setBody(''); setExtra(EMPTY_EXTRA); setVariants([]); setSelectedIds([]);
          setScheduledAt(''); setExpiresAt('');
        }
        loadHistory();
        setCampaignTick((n) => n + 1);
      } catch (e) {
        setError(e.response?.data?.message || 'Could not send notification.');
      } finally {
        setSending(false);
      }
      return;
    }
    try {
      const { data } = await client.post('/api/admin/notifications/send', {
        audience,
        targetIds: isPersonal ? selectedIds : undefined,
        segments: canSegment && segments.length ? segments : undefined,
        title,
        body,
      });
      setResult(data);
      setTitle('');
      setBody('');
      setSelectedIds([]);
      loadHistory();
    } catch (e) {
      setError(e.response?.data?.message || 'Could not send notification.');
    } finally {
      setSending(false);
    }
  };


  return (
    <div>
      <h1 className="page-title">Notifications</h1>
      <p className="muted" style={{ marginTop: -8, marginBottom: 16 }}>
        Send an in-app + push notification to all customers, all astrologers, or specific people.
      </p>

      <div className="card" style={{ maxWidth: 560, padding: 20, marginBottom: 24 }}>
        <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>Audience</label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
          {AUDIENCES.map((a) => (
            <button
              key={a.value}
              className={`btn ${audience === a.value ? '' : 'secondary'}`}
              onClick={() => setAudience(a.value)}
              type="button"
            >
              {a.label}
            </button>
          ))}
        </div>

        {canSegment && (
          <div style={{ marginBottom: 14 }}>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>
              Limit to customer groups <span className="muted" style={{ fontWeight: 400 }}>(optional)</span>
            </label>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              {allSegments.map((seg) => (
                <label key={seg.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={segments.includes(seg.id)}
                    onChange={() => setSegments((cur) => (
                      cur.includes(seg.id) ? cur.filter((x) => x !== seg.id) : [...cur, seg.id]
                    ))}
                  />
                  {seg.label || seg.id}
                </label>
              ))}
              {!allSegments.length && <span className="muted" style={{ fontSize: 12 }}>No groups configured.</span>}
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              Tick none to reach everyone. Groups come from Audience Targeting.
            </div>
          </div>
        )}

        {!isPersonal && reach && !advanced && (
          <div className="muted" style={{ fontSize: 13, marginBottom: 14, lineHeight: 1.6 }}>
            <div>
              In-app bell list: <strong>{fmtN(reach.recipientCount)}</strong>{' '}
              {audience === 'all_astrologers' ? 'astrologers' : 'customers'}
              {reach.skippedSegment > 0 && <> &middot; {fmtN(reach.skippedSegment)} excluded by group</>}
              {reach.skippedDeleted > 0 && <> &middot; {fmtN(reach.skippedDeleted)} deleted account{reach.skippedDeleted === 1 ? '' : 's'} skipped</>}
            </div>
            {reach.withPushToken != null && (
              <div>
                Pop-up on the phone: <strong style={{ color: '#16a34a' }}>{fmtN(reach.withPushToken)}</strong>
                {reach.phones > reach.withPushToken && <> ({fmtN(reach.phones)} phones)</>}
                {reach.uninstalled > 0 && <> &middot; {fmtN(reach.uninstalled)} have uninstalled the app</>}
                {reach.noToken > 0 && <> &middot; {fmtN(reach.noToken)} never turned on notifications</>}
              </div>
            )}
            {reach.truncated && <div><strong>Counts may under-report</strong></div>}
          </div>
        )}

        {isPersonal && (
          <>
            <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>
              Search {isAstrologer ? 'astrologers' : 'customers'} by name or phone — click to add, click again to remove
            </label>
            <input
              type="text"
              value={personFilter}
              onChange={(e) => setPersonFilter(e.target.value)}
              placeholder="Type to filter…"
              style={{ width: '100%', marginBottom: 8 }}
            />

            {selectedPeople.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                {selectedPeople.map((p) => (
                  <span
                    key={p.id}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 6,
                      background: '#fdecea', color: '#7d1f1f', border: '1px solid #f3c8c4',
                      borderRadius: 999, padding: '4px 6px 4px 10px', fontSize: 13,
                    }}
                  >
                    {personLabel(p, isAstrologer)}
                    <button
                      type="button"
                      onClick={() => toggleSelect(p.id)}
                      aria-label={`Remove ${personLabel(p, isAstrologer)}`}
                      style={{
                        background: 'none', border: 'none', cursor: 'pointer', color: '#7d1f1f',
                        fontWeight: 700, lineHeight: 1, padding: '0 2px', fontSize: 15,
                      }}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}

            <div style={{ border: '1px solid #ddd', borderRadius: 8, maxHeight: 190, overflowY: 'auto', marginBottom: 14 }}>
              {filteredPeople.map((p) => {
                const checked = selectedIds.includes(p.id);
                return (
                  <div
                    key={p.id}
                    onClick={() => toggleSelect(p.id)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '8px 12px', cursor: 'pointer',
                      background: checked ? '#fdecea' : 'transparent',
                      borderBottom: '1px solid #f1f1f1',
                    }}
                  >
                    <input type="checkbox" checked={checked} readOnly style={{ pointerEvents: 'none' }} />
                    <span>{personLabel(p, isAstrologer)}</span>
                  </div>
                );
              })}
              {filteredPeople.length === 0 && (
                <div style={{ padding: 12, color: '#999' }}>No matches</div>
              )}
            </div>
          </>
        )}

        <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>Title</label>
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Diwali Offer"
          style={{ width: '100%', marginBottom: 14 }}
        />

        <label style={{ display: 'block', marginBottom: 6, fontWeight: 600 }}>Message</label>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="e.g. Get 20% off your first consultation today!"
          rows={4}
          style={{ width: '100%', marginBottom: 14 }}
        />

        <div style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            More options <span className="muted" style={{ fontWeight: 400 }}>(optional, tap one to open)</span>
          </div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
            You can send without opening any of these.
          </div>

          <Option icon="📅" title="Send later" hint="pick a date and time, or save as a draft" on={when !== 'now'}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              {[['now', 'Send right away'], ['schedule', 'Send at a time'], ['draft', 'Save as draft']].map(([k, l]) => (
                <button key={k} type="button" className={`btn ${when === k ? '' : 'secondary'}`} onClick={() => setWhen(k)}>{l}</button>
              ))}
            </div>
            {when === 'schedule' && (
              <>
                <label className="muted" style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>Date and time (India time)</label>
                <input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
                <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>Good times: 12 to 1pm and 6 to 9pm.</div>
              </>
            )}
            {when === 'draft' && <div className="muted" style={{ fontSize: 12 }}>It is saved, not sent. Find it under "Scheduled &amp; sent campaigns" below.</div>}
            <label className="muted" style={{ fontSize: 12.5, display: 'block', margin: '12px 0 4px' }}>Don't send it after (optional)</label>
            <input type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
            <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>If it is late for any reason, it is dropped instead of arriving at the wrong time.</div>
          </Option>

          <Option icon="🇮🇳" title="Hindi version" hint="for people using the app in Hindi" on={hindiOn}>
            <label className="muted" style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>Title in Hindi</label>
            <input value={extra.title_hi} maxLength={65} onChange={(e) => setExtra({ ...extra, title_hi: e.target.value })} style={{ width: '100%', marginBottom: 10 }} />
            <label className="muted" style={{ fontSize: 12.5, display: 'block', marginBottom: 4 }}>Message in Hindi</label>
            <textarea value={extra.body_hi} maxLength={240} rows={3} onChange={(e) => setExtra({ ...extra, body_hi: e.target.value })} style={{ width: '100%' }} />
            <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>Left empty, Hindi users get the English message.</div>
          </Option>

          <Option icon="🖼️" title="Picture" hint="shows on Android and in the app's bell list" on={!!extra.image_url}>
            <ImageField
              value={extra.image_url}
              onChange={(url) => setExtra({ ...extra, image_url: url })}
              label="Picture"
              recommendedWidth={1024}
              recommendedHeight={512}
            />
            <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>Keep it under 1 MB. iPhones will show it after the next app update.</div>
          </Option>

          <Option icon="👆" title="What opens when they tap it" hint={extra.deep_link ? (DEEP_LINKS.find(([v]) => v === extra.deep_link) || [])[1] : 'the notification list'} on={!!extra.deep_link}>
            <select value={extra.deep_link} onChange={(e) => setExtra({ ...extra, deep_link: e.target.value })} style={{ width: '100%' }}>
              {DEEP_LINKS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Option>

          <Option icon="👀" title="See it on a phone" hint="preview">
            <PhonePreview title={title} body={body} imageUrl={extra.image_url} />
            {hindiOn && (
              <div style={{ marginTop: 10 }}>
                <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>In Hindi</div>
                <PhonePreview title={extra.title_hi} body={extra.body_hi} imageUrl={extra.image_url} />
              </div>
            )}
          </Option>

          {!isPersonal && (
            <Option icon="🎯" title="Send only to some people" hint="by money, activity, language, age…" on={filterCount > 0}>
              <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>Fill only what you need. Empty boxes are ignored.</div>
              {FILTER_GROUPS.map((g) => (
                <div key={g.title} style={{ marginBottom: 12 }}>
                  <div className="muted" style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', marginBottom: 6 }}>{g.title}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    {g.fields.map((f) => (
                      <div key={f.key} style={{ flex: f.type === 'bool' ? '1 1 100%' : '0 1 230px' }}>
                        {f.type === 'bool' ? (
                          <label style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 13 }}>
                            <input type="checkbox" checked={!!filters[f.key]} onChange={(e) => setFilter(f.key, e.target.checked, 'bool')} />
                            {f.label}
                          </label>
                        ) : (
                          <>
                            <label className="muted" style={{ fontSize: 11.5, display: 'block', marginBottom: 3 }}>{f.label}</label>
                            {f.type === 'select' ? (
                              <select value={filters[f.key] ?? ''} onChange={(e) => setFilter(f.key, e.target.value, 'select')} style={{ width: '100%' }}>
                                {f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                              </select>
                            ) : (
                              <input type={f.type === 'num' ? 'number' : 'text'} value={filters[f.key] ?? ''} onChange={(e) => setFilter(f.key, e.target.value, f.type)} style={{ width: '100%' }} />
                            )}
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </Option>
          )}

          {!!templates.length && (
            <Option icon="💾" title="Use a saved message" hint="fills the boxes for you">
              <select
                defaultValue=""
                onChange={(e) => {
                  const t = templates.find((x) => x.id === e.target.value);
                  if (!t) return;
                  setTitle(t.title || ''); setBody(t.body || '');
                  setExtra({ title_hi: t.title_hi || '', body_hi: t.body_hi || '', image_url: t.image_url || '', deep_link: t.deep_link || '' });
                  setCategory(t.category || 'promotional');
                }}
                style={{ width: '100%' }}
              >
                <option value="">Pick one…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Option>
          )}

          <Option icon="🧪" title="Try two versions" hint="half get one message, half the other" on={variants.length > 0}>
            {!variants.length && <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>Later you can see which one got more taps.</div>}
            {variants.map((v, i) => (
              <div key={i} style={{ border: '1px solid rgba(127,127,127,.3)', borderRadius: 8, padding: 10, marginBottom: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>Version {v.key}</strong>
                  <button className="btn secondary" type="button" onClick={() => setVariants((c) => c.filter((_, j) => j !== i))}>Remove</button>
                </div>
                <CopyFields value={v} showImage={false} onChange={(next) => setVariants((c) => c.map((x, j) => (j === i ? { ...x, ...next } : x)))} />
              </div>
            ))}
            <button
              className="btn secondary"
              type="button"
              onClick={() => setVariants((c) => [...c, { key: String.fromCharCode(66 + c.length), weight: 1, title, body, title_hi: extra.title_hi, body_hi: extra.body_hi }])}
            >
              Add another version
            </button>
          </Option>

          <Option icon="🛡️" title="Message type and limits" hint={`${TYPE_WORDS[category]} · ${limitsChanged ? 'limits changed' : 'normal limits'}`} on={category !== 'promotional' || limitsChanged}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              {CATEGORIES.map((c) => (
                <button key={c.value} type="button" className={`btn ${category === c.value ? '' : 'secondary'}`} onClick={() => setCategory(c.value)}>
                  {TYPE_WORDS[c.value]}
                </button>
              ))}
            </div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
              {category === 'transactional'
                ? 'Always delivered, even at night and to people who turned offers off. Use only for real order or session updates.'
                : 'People who turned these off in their app settings will not get it.'}
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, marginBottom: 6 }}>
              <input type="checkbox" checked={respectQuiet} disabled={category === 'transactional'} onChange={(e) => setRespectQuiet(e.target.checked)} />
              <span>Don't send at night (10pm to 8am)</span>
            </label>
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
              <input type="checkbox" checked={respectCap} disabled={category === 'transactional'} onChange={(e) => setRespectCap(e.target.checked)} />
              <span>Only one offer per person per day <span className="muted">(untick to send a second one the same day)</span></span>
            </label>
          </Option>
        </div>

        {advanced && (
          <div style={{ fontSize: 13, padding: 10, borderRadius: 8, background: 'rgba(127,127,127,.08)', border: '1px solid rgba(127,127,127,.3)', marginBottom: 14, lineHeight: 1.6 }}>
            {isPersonal
              ? <>Going to <strong>{fmtN(selectedIds.length)}</strong> chosen {isAstrologer ? 'astrologer(s)' : 'customer(s)'}.</>
              : advPreview
                ? <>Phones it will pop up on: <strong style={{ color: '#16a34a' }}>{fmtN(advPreview.wouldReach)}</strong> of {fmtN(advPreview.matched)} people.</>
                : 'Counting who it reaches…'}
            {advPreview?.suppressed > 0 && (
              <div className="muted" style={{ fontSize: 12 }}>
                Not on their phone: {Object.entries(advPreview.breakdown || {}).sort((a, b) => b[1] - a[1])
                  .map(([k, v]) => `${SUPPRESSION_LABELS[k] || k} ${fmtN(v)}`).join(' · ')}
              </div>
            )}
          </div>
        )}

        {error && <p style={{ color: '#dc2626', marginBottom: 12 }}>{error}</p>}
        {result?.advanced && (
          <div style={{ marginBottom: 12, padding: 10, borderRadius: 8, background: 'rgba(22,163,74,.1)', border: '1px solid rgba(22,163,74,.4)', fontSize: 13 }}>
            {result.mode === 'draft' && 'Saved as a draft. It is under "Scheduled & sent campaigns" below.'}
            {result.mode === 'schedule' && `Scheduled for ${new Date(result.campaign?.scheduled_at).toLocaleString()}. It is under "Scheduled & sent campaigns" below, where you can cancel it.`}
            {result.mode === 'now' && (
              <>Sent. It popped up on <strong>{fmtN(result.stats?.sent)}</strong> phones{result.stats?.suppressed ? `, ${fmtN(result.stats.suppressed)} held back` : ''}{result.stats?.failed ? `, ${fmtN(result.stats.failed)} failed` : ''}.</>
            )}
          </div>
        )}
        {result && !result.advanced && (
          <div className="muted" style={{ marginBottom: 12, lineHeight: 1.6 }}>
            <div>
              Sent to {fmtN(result.recipientCount)} recipient(s)
              {result.targetNames?.length ? ` (${result.targetNames.join(', ')})` : ''} in the app's bell list.
            </div>
            {result.pushReady === false ? (
              <div>Push is switched off on the server (Firebase not configured).</div>
            ) : (
              <div>
                Pop-up: <strong style={{ color: '#16a34a' }}>{fmtN(result.pushSuccess)}</strong> phones accepted it
                {result.pushFailure > 0 && <>, {fmtN(result.pushFailure)} refused</>}
                {result.failureCodes && Object.keys(result.failureCodes).length > 0 && (
                  <> ({Object.entries(result.failureCodes).map(([k, v]) => `${FAIL_LABEL[k] || k}: ${v}`).join(', ')})</>
                )}
                {result.uninstalled > 0 && <> &middot; {fmtN(result.uninstalled)} have uninstalled</>}
                {result.noToken > 0 && <> &middot; {fmtN(result.noToken)} never turned on notifications</>}
              </div>
            )}
          </div>
        )}

        <button className="btn" onClick={send} disabled={sending}>
          {sending ? 'Sending…' : (advanced && when === 'schedule') ? 'Schedule Notification' : (advanced && when === 'draft') ? 'Save Draft' : 'Send Notification'}
        </button>
      </div>

      <h2 className="page-title" style={{ fontSize: 18 }}>More tools</h2>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {TOOLS.map((t) => (
          <button key={t.key} type="button" className={`btn ${tool === t.key ? '' : 'secondary'}`} onClick={() => setTool(tool === t.key ? null : t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {tool === 'campaigns' && <div style={{ marginBottom: 24 }}><Campaigns reload={campaignTick} /></div>}
      {tool === 'automations' && <div style={{ marginBottom: 24 }}><Automations /></div>}
      {tool === 'templates' && <div style={{ marginBottom: 24 }}><Templates templates={templates} reload={loadTemplates} /></div>}
      {tool === 'reach' && <div style={{ marginBottom: 24 }}><Reach /></div>}

      <h2 className="page-title" style={{ fontSize: 18 }}>Sent history</h2>
      <NotificationHistory reload={historyTick} />
    </div>
  );
}
