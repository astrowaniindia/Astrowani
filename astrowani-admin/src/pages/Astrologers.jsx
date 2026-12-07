import { useEffect, useState, useMemo } from 'react';
import client from '../api/client';
import Modal from '../components/Modal';
import ImageField from '../components/ImageField';
import ActionMenu from '../components/ActionMenu';
import AstrologerHistory from '../components/AstrologerHistory';
import AstrologerNotesModal from '../components/AstrologerNotesModal';

function StatusBadge({ s, isSuspended }) {
  if (isSuspended) return <span className="badge red"><span className="badge-dot" /> Suspended</span>;
  if (s === 'approved') return <span className="badge green"><span className="badge-dot" /> Approved</span>;
  if (s === 'rejected') return <span className="badge red"><span className="badge-dot" /> Rejected</span>;
  return <span className="badge amber"><span className="badge-dot" /> Pending Review</span>;
}

// Display-only "was" price, struck through in the customer app next to the real
// rate (sql/astrologer_original_prices.sql). It never changes what anyone pays.
// Mirrors src/originalPrice.js strikePrice(): shown only when HIGHER than a rate
// above zero. The server applies the same rule again when customers load the list.
function strikeShown(original, live) {
  const o = Number(original);
  const l = Number(live);
  if (original === '' || original === null || original === undefined) return false;
  return Number.isFinite(o) && Number.isFinite(l) && o > 0 && l > 0 && o > l;
}

function OriginalPricePreview({ original, live }) {
  const l = Number(live) || 0;
  if (original === '' || original === null || original === undefined) {
    return <small className="muted">No strike. Customers see ₹{l}/min.</small>;
  }
  const o = Number(original);
  if (!Number.isFinite(o) || o <= 0) return <small style={{ color: '#c62828' }}>Must be a number above 0.</small>;
  if (!strikeShown(o, l)) {
    return <small style={{ color: '#b26a00' }}>Not shown: it must be higher than the real rate (₹{l}/min).</small>;
  }
  return (
    <small>
      Customers will see <s style={{ color: '#888' }}>₹{o}</s> <b>₹{l}/min</b>
    </small>
  );
}

function HiddenBadge({ hidden }) {
  if (hidden !== true) return null;
  return <span className="badge" title="Hidden from customers (apps, free calls, website)">🙈 Hidden</span>;
}

function AstroBadge({ badge }) {
  if (!badge) return null;
  if (badge === 'celebrity') return <span className="badge amber">⭐ Celebrity</span>;
  if (badge === 'top_rated') return <span className="badge green">🏆 Top Rated</span>;
  return <span className="badge blue">✓ Verified</span>;
}

const PAGE_SIZE = 18;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Mirrors astrologerVisibleToCustomers() + astrologerProfileComplete() in the
// backend's index.js. An approved astrologer missing any of these is still hidden
// from customers, so the admin must be able to see WHY before approving.
function missingForCustomers(r) {
  const s = (v) => (v == null ? '' : String(v)).trim();
  const missing = [];
  if (!s(r.first_name)) missing.push('name');
  if (!EMAIL_RE.test(s(r.email))) missing.push(s(r.email) ? 'valid email' : 'email');
  if (!s(r.gender)) missing.push('gender');
  if (!(Number(r.experience) > 0)) missing.push('experience');
  if (!s(r.profile_pic_url)) missing.push('profile photo');
  const langs = Array.isArray(r.languages) ? r.languages : (s(r.languages) ? [r.languages] : []);
  if (langs.length === 0) missing.push('language');
  if (!(Number(r.chat_charge_per_minute) > 0 || Number(r.call_charge_per_minute) > 0 || Number(r.video_charge_per_minute) > 0)) {
    missing.push('per-minute rates');
  }
  return missing;
}

function fmtDate(v) {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

const BLANK_ASTROLOGER = {
  first_name: '', last_name: '', phone_number: '', email: '', gender: '',
  experience: '', languages: '', bio: '', profile_pic_url: '', specialties: [],
  chat_charge_per_minute: '', call_charge_per_minute: '', video_charge_per_minute: '',
  is_chat_enabled: true, is_call_enabled: true, is_video_call_enabled: true,
  badge: '', admin_notes: '',
};

export default function Astrologers() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [topup, setTopup] = useState(null);
  const [amount, setAmount] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [viewMode, setViewMode] = useState('grid'); // 'grid' | 'table'
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(null);
  const [categories, setCategories] = useState([]);
  const [viewing, setViewing] = useState(null);
  // Which part of the Details window is open: 'consultations' | 'transactions' | 'withdrawals' | 'profile'.
  const [viewTab, setViewTab] = useState('consultations');
  const [sortBy, setSortBy] = useState('default'); // 'default' | 'balance'
  const openDetails = (r, tab = 'consultations') => { setViewTab(tab); setViewing(r); };
  const [notesFor, setNotesFor] = useState(null);
  const [noteCounts, setNoteCounts] = useState({});
  useEffect(() => {
    client.get('/api/admin/astrologer-notes/counts')
      .then(({ data }) => setNoteCounts(data.counts || {}))
      .catch(() => {});
  }, []);
  const notesButton = (r) => {
    const n = noteCounts[r.id] || 0;
    return (
      <button
        type="button"
        className="btn sm secondary"
        onClick={() => setNotesFor(r)}
        title={n ? `${n} note${n === 1 ? '' : 's'}` : 'Add a note about this astrologer'}
        style={{ whiteSpace: 'nowrap', ...(n ? { color: '#b91c1c', borderColor: '#fca5a5' } : {}) }}
      >
        📝 Notes{n ? ` (${n})` : ''}
      </button>
    );
  };

  const load = async () => {
    setLoading(true);
    const { data } = await client.get('/api/admin/astrologers');
    setRows(data.data || []);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  useEffect(() => {
    client.get('/api/admin/categories')
      .then(({ data }) => setCategories(data.data || []))
      .catch(() => setCategories([]));
  }, []);

  useEffect(() => { setPage(1); }, [search, statusFilter, sortBy]);

  const counts = useMemo(() => {
    const approved = rows.filter((r) => r.approval_status === 'approved' && !r.is_suspended).length;
    const pending = rows.filter((r) => r.approval_status === 'pending').length;
    const suspended = rows.filter((r) => !!r.is_suspended).length;
    const withMoney = rows.filter((r) => Number(r.wallet_balance) > 0);
    const held = withMoney.reduce((sum, r) => sum + Number(r.wallet_balance), 0);
    return { all: rows.length, approved, pending, suspended, withMoney: withMoney.length, held };
  }, [rows]);

  const matchesFilter = (r) => {
    if (statusFilter === 'money') return Number(r.wallet_balance) > 0;
    if (statusFilter === 'suspended') return !!r.is_suspended;
    if (statusFilter === 'approved') return r.approval_status === 'approved' && !r.is_suspended;
    if (statusFilter === 'pending') return r.approval_status === 'pending' && !r.is_suspended;
    if (statusFilter === 'rejected') return r.approval_status === 'rejected' && !r.is_suspended;
    return true;
  };

  const matchesSearch = (r) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const fullName = `${r.first_name || ''} ${r.last_name || ''}`.toLowerCase();
    const phone = (r.phone_number || '').toLowerCase();
    const email = (r.email || '').toLowerCase();
    return fullName.includes(q) || phone.includes(q) || email.includes(q);
  };

  const filteredRows = rows.filter((r) => matchesFilter(r) && matchesSearch(r));
  // 'Has money' always lists the biggest balance first.
  if (sortBy === 'balance' || statusFilter === 'money') {
    filteredRows.sort((a, b) => Number(b.wallet_balance || 0) - Number(a.wallet_balance || 0));
  }
  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const pageRows = filteredRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const patch = async (id, body) => {
    await client.patch(`/api/admin/astrologers/${id}`, body);
    await load();
  };

  // Hide/Unhide = astrologers.hidden_from_customers. It takes the astrologer out of
  // every customer list, the free-call pool, their public website profile and the
  // sitemap, while they can still log in and use their own app. Used for test and
  // App Review accounts. It does not suspend anyone.
  const toggleHidden = async (r) => {
    const hide = r.hidden_from_customers !== true;
    const msg = hide
      ? `Hide ${name(r)} from customers?\n\nThey disappear from the customer apps, the free-call list and their public website profile. They can still log in to the astrologer app.`
      : `Show ${name(r)} to customers again?\n\nIf their profile is approved and complete, they will reappear in the customer apps and on the website.`;
    if (!window.confirm(msg)) return;
    try {
      await patch(r.id, { hidden_from_customers: hide });
    } catch (e) {
      window.alert(e?.response?.data?.message || 'Could not update. Please try again.');
    }
  };

  const hiddenItem = (r) => ({
    label: r.hidden_from_customers ? 'Unhide (show to customers)' : 'Hide from customers',
    onClick: () => toggleHidden(r),
  });

  const saveEdit = async () => {
    setBusy(true);
    try {
      await patch(editing.id, {
        approval_status: editing.approval_status,
        is_suspended: editing.is_suspended,
        chat_charge_per_minute: Number(editing.chat_charge_per_minute) || 0,
        call_charge_per_minute: Number(editing.call_charge_per_minute) || 0,
        video_charge_per_minute: Number(editing.video_charge_per_minute) || 0,
        is_chat_enabled: editing.is_chat_enabled,
        is_call_enabled: editing.is_call_enabled,
        is_video_call_enabled: editing.is_video_call_enabled,
        admin_notes: editing.admin_notes,
        first_name: editing.first_name,
        last_name: editing.last_name,
        email: (editing.email || '').trim(),
        ...(editing.gender ? { gender: editing.gender } : {}),
        experience: Number(editing.experience) || 0,
        languages: (editing.languages || '').split(',').map((s) => s.trim()).filter(Boolean),
        bio: editing.bio || '',
        profile_pic_url: editing.profile_pic_url || '',
        badge: editing.badge || null,
        allow_reviews_without_session: !!editing.allow_reviews_without_session,
      });
      // The struck-through "was" prices have their own route: it writes only the
      // three original_* columns and never the real rates above.
      const asInput = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
      await client.put(`/api/admin/astrologers/${editing.id}/original-prices`, {
        chat: asInput(editing.original_chat_price),
        call: asInput(editing.original_call_price),
        video: asInput(editing.original_video_price),
      });
      await load();
      setEditing(null);
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const saveNew = async () => {
    if (!creating.phone_number?.trim()) return alert('Phone number is required');
    if (!creating.first_name?.trim()) return alert('First name is required');
    setBusy(true);
    try {
      const payload = {
        ...creating,
        experience: Number(creating.experience) || 0,
        languages: (creating.languages || '').split(',').map((s) => s.trim()).filter(Boolean),
        chat_charge_per_minute: Number(creating.chat_charge_per_minute) || 0,
        call_charge_per_minute: Number(creating.call_charge_per_minute) || 0,
        video_charge_per_minute: Number(creating.video_charge_per_minute) || 0,
        badge: creating.badge || null,
      };
      await client.post('/api/admin/astrologers', payload);
      setCreating(null);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const remove = async (r) => {
    const label = name(r);
    if (!confirm(`Delete ${label}?`)) return;
    setBusy(true);
    try {
      await client.delete(`/api/admin/astrologers/${r.id}`);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const unlockCharges = async (r) => {
    if (!confirm(`Allow ${name(r)} to edit rates once again?`)) return;
    setBusy(true);
    try {
      await client.post(`/api/admin/astrologers/${r.id}/unlock-charges`);
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const submitTopup = async () => {
    const amt = Number(amount);
    if (!amt) return;
    setBusy(true);
    try {
      await client.post(`/api/admin/astrologers/${topup.id}/wallet`, { amount: amt });
      setTopup(null);
      setAmount('');
      await load();
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setBusy(false); }
  };

  const name = (r) => `${r.first_name || ''} ${r.last_name || ''}`.trim() || 'Astrologer';
  // specialties are stored as category ids; show their names.
  const catName = useMemo(() => {
    const m = {};
    categories.forEach((c) => { m[c.id] = c.name; });
    return m;
  }, [categories]);
  const specialtyNames = (r) => (Array.isArray(r.specialties) ? r.specialties : [])
    .map((id) => catName[id])
    .filter(Boolean);
  const set = (k, v) => setEditing((p) => ({ ...p, [k]: v }));
  const setNew = (k, v) => setCreating((p) => ({ ...p, [k]: v }));
  const openEdit = (r) => setEditing({
    ...r,
    languages: Array.isArray(r.languages) ? r.languages.join(', ') : (r.languages || ''),
    original_chat_price: r.original_chat_price ?? '',
    original_call_price: r.original_call_price ?? '',
    original_video_price: r.original_video_price ?? '',
  });

  return (
    <div>
      {/* Header with View Toggle */}
      <div className="page-header">
        <div>
          <h1>Astrologers Directory</h1>
          <p>Review onboarded astrologers, vetting statuses, consultation fees, and wallet earnings.</p>
        </div>
        <div className="btn-group">
          {/* Card View vs Table View Toggle */}
          <div className="view-toggle">
            <button
              type="button"
              className={`view-toggle-btn${viewMode === 'grid' ? ' active' : ''}`}
              onClick={() => setViewMode('grid')}
            >
              🗂️ Cards
            </button>
            <button
              type="button"
              className={`view-toggle-btn${viewMode === 'table' ? ' active' : ''}`}
              onClick={() => setViewMode('table')}
            >
              📄 Table
            </button>
          </div>
          <button className="btn sm" onClick={() => setCreating({ ...BLANK_ASTROLOGER })}>
            <span>+</span> Add Astrologer
          </button>
        </div>
      </div>

      {/* Mini KPI Summary Banner */}
      <div className="stat-grid" style={{ marginBottom: 20 }}>
        <div className="stat" style={{ padding: '16px 20px' }}>
          <div className="label">Total Onboarded</div>
          <div className="value" style={{ fontSize: 26, marginTop: 4 }}>{counts.all}</div>
        </div>
        <div className="stat" style={{ padding: '16px 20px' }}>
          <div className="label">Approved & Active</div>
          <div className="value" style={{ fontSize: 26, marginTop: 4, color: 'var(--emerald)' }}>{counts.approved}</div>
        </div>
        <div className="stat" style={{ padding: '16px 20px' }}>
          <div className="label">Pending Review</div>
          <div className="value" style={{ fontSize: 26, marginTop: 4, color: 'var(--amber)' }}>{counts.pending}</div>
        </div>
        <div className="stat" style={{ padding: '16px 20px' }}>
          <div className="label">Suspended</div>
          <div className="value" style={{ fontSize: 26, marginTop: 4, color: 'var(--crimson)' }}>{counts.suspended}</div>
        </div>
        <div className="stat" style={{ padding: '16px 20px', cursor: 'pointer' }} onClick={() => setStatusFilter('money')} title="Show astrologers with money in their wallet">
          <div className="label">Money in wallets</div>
          <div className="value" style={{ fontSize: 26, marginTop: 4, color: 'var(--emerald)' }}>₹{counts.held.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</div>
          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>{counts.withMoney} astrologer{counts.withMoney === 1 ? '' : 's'}</div>
        </div>
      </div>

      {/* Search & Segmented Filter Tabs */}
      <div className="search-toolbar">
        <div className="input-with-icon">
          <svg className="input-icon" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clipRule="evenodd" />
          </svg>
          <input
            type="text"
            placeholder="Search by name, phone number, or email…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {/* Filter Tabs */}
        <div className="tabs-row">
          <button
            type="button"
            className={`tab-btn${statusFilter === 'all' ? ' active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            All <span className="tab-count">{counts.all}</span>
          </button>
          <button
            type="button"
            className={`tab-btn${statusFilter === 'approved' ? ' active' : ''}`}
            onClick={() => setStatusFilter('approved')}
          >
            Approved <span className="tab-count">{counts.approved}</span>
          </button>
          <button
            type="button"
            className={`tab-btn${statusFilter === 'pending' ? ' active' : ''}`}
            onClick={() => setStatusFilter('pending')}
          >
            Pending <span className="tab-count">{counts.pending}</span>
          </button>
          <button
            type="button"
            className={`tab-btn${statusFilter === 'suspended' ? ' active' : ''}`}
            onClick={() => setStatusFilter('suspended')}
          >
            Suspended <span className="tab-count">{counts.suspended}</span>
          </button>
          <button
            type="button"
            className={`tab-btn${statusFilter === 'money' ? ' active' : ''}`}
            onClick={() => setStatusFilter('money')}
            title="Wallet balance above ₹0, biggest first"
          >
            💰 Has money <span className="tab-count">{counts.withMoney}</span>
          </button>
        </div>
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} style={{ maxWidth: 210 }} title="Sort order">
          <option value="default">Sort: newest first</option>
          <option value="balance">Sort: wallet balance, high to low</option>
        </select>
      </div>

      {/* ── CARD VIEW (Intuitive & Human-Friendly) ── */}
      {viewMode === 'grid' && (
        <div className="astro-grid">
          {loading && <div className="card empty" style={{ gridColumn: '1 / -1' }}>Loading astrologers…</div>}
          {!loading && filteredRows.length === 0 && (
            <div className="card empty" style={{ gridColumn: '1 / -1' }}>No astrologers match the selected filters.</div>
          )}
          {pageRows.map((r) => (
            <div className="astro-card" key={r.id}>
              <div>
                <div className="astro-card-top">
                  <div className="astro-card-avatar" style={{ cursor: 'pointer' }} onClick={() => openDetails(r)} title="Open full history">
                    {r.profile_pic_url ? (
                      <img src={r.profile_pic_url} alt="" style={{ width: '100%', height: '100%', borderRadius: 12, objectFit: 'cover' }} />
                    ) : (
                      (r.first_name || 'A').charAt(0).toUpperCase()
                    )}
                  </div>
                  <div className="astro-card-info">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div className="astro-card-name" style={{ cursor: 'pointer' }} onClick={() => openDetails(r)} title="Open full history">{name(r)}</div>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <StatusBadge s={r.approval_status} isSuspended={r.is_suspended} />
                        <HiddenBadge hidden={r.hidden_from_customers} />
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                      {r.phone_number || 'No phone'} • {r.experience ? `${r.experience} yrs` : 'New'}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, wordBreak: 'break-all' }}>
                      {r.email || 'No email'}
                    </div>
                    {r.badge && (
                      <div style={{ marginTop: 4 }}>
                        <AstroBadge badge={r.badge} />
                      </div>
                    )}
                  </div>
                </div>

                {/* Specialties */}
                <div className="astro-card-specialties">
                  {specialtyNames(r).length > 0 ? (
                    <>
                      {specialtyNames(r).slice(0, 3).map((sp, i) => (
                        <span key={i} className="specialty-tag">{sp}</span>
                      ))}
                      {specialtyNames(r).length > 3 && (
                        <span className="specialty-tag">+{specialtyNames(r).length - 3} more</span>
                      )}
                    </>
                  ) : (
                    <span className="specialty-tag">No specialties</span>
                  )}
                </div>

                {!r.is_suspended && r.approval_status !== 'rejected' && missingForCustomers(r).length > 0 && (
                  <div style={{ fontSize: 12, color: 'var(--crimson)', margin: '8px 0', lineHeight: 1.4 }}>
                    Customers won't see this astrologer until they add: {missingForCustomers(r).join(', ')}
                  </div>
                )}

                {/* Rates Box */}
                <div className="astro-card-rates">
                  <div className="rate-item">
                    <span className="rate-item-label">Chat</span>
                    <span className="rate-item-val">₹{r.chat_charge_per_minute || 0}/m</span>
                  </div>
                  <div style={{ width: 1, height: 20, background: 'var(--border)' }} />
                  <div className="rate-item">
                    <span className="rate-item-label">Audio</span>
                    <span className="rate-item-val">₹{r.call_charge_per_minute || 0}/m</span>
                  </div>
                  <div style={{ width: 1, height: 20, background: 'var(--border)' }} />
                  <div className="rate-item">
                    <span className="rate-item-label">Video</span>
                    <span className="rate-item-val">₹{r.video_charge_per_minute || 0}/m</span>
                  </div>
                </div>
              </div>

              {/* Card Footer */}
              <div className="astro-card-footer">
                <div className="wallet-badge-clean" style={{ cursor: 'pointer' }} onClick={() => openDetails(r, 'transactions')} title="See every transaction">
                  ₹{(r.wallet_balance ?? 0).toLocaleString('en-IN')}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {r.is_suspended ? (
                    <button
                      type="button"
                      className="btn sm"
                      style={{ background: 'var(--amber)', color: '#fff' }}
                      onClick={() => patch(r.id, { is_suspended: false })}
                    >
                      Unsuspend
                    </button>
                  ) : r.approval_status === 'pending' ? (
                    <button
                      type="button"
                      className="btn sm"
                      style={{ background: 'var(--emerald)' }}
                      onClick={() => patch(r.id, { approval_status: 'approved' })}
                    >
                      ✓ Approve
                    </button>
                  ) : null}
                  {notesButton(r)}
                  <button
                    type="button"
                    className="btn sm secondary"
                    onClick={() => openDetails(r)}
                  >
                    Details
                  </button>
                  <button
                    type="button"
                    className="btn sm secondary"
                    onClick={() => openEdit(r)}
                  >
                    Edit
                  </button>
                  <ActionMenu items={[
                    r.approval_status !== 'approved' &&
                      { label: 'Approve Profile', onClick: () => patch(r.id, { approval_status: 'approved' }) },
                    r.approval_status !== 'rejected' &&
                      { label: 'Reject Profile', onClick: () => patch(r.id, { approval_status: 'rejected' }) },
                    { label: r.is_suspended ? 'Unsuspend Account' : 'Suspend Account', onClick: () => patch(r.id, { is_suspended: !r.is_suspended }) },
                    hiddenItem(r),
                    { label: 'Adjust Wallet', onClick: () => { setTopup(r); setAmount(''); } },
                    { label: r.allow_reviews_without_session ? 'Limit reviews to consulted customers' : 'Let anyone review (before first paid call)', onClick: () => patch(r.id, { allow_reviews_without_session: !r.allow_reviews_without_session }) },
                    { label: 'Delete Profile', danger: true, onClick: () => remove(r) },
                  ]} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ── TABLE VIEW (Compact Data Grid) ── */}
      {viewMode === 'table' && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Astrologer</th>
                <th>Contact</th>
                <th>Status</th>
                <th>Badges</th>
                <th>Charges (Chat/Call/Video)</th>
                <th>Wallet Balance</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
              {!loading && filteredRows.length === 0 && <tr><td colSpan={7} className="empty">No astrologers found.</td></tr>}
              {pageRows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <div className="avatar-cell">
                      <div className="user-avatar-circle">
                        {(r.first_name || 'A').charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="cell-title">{name(r)}</div>
                        <div className="cell-sub">{r.experience ? `${r.experience} yrs exp` : 'New'}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.phone_number || '—'}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{r.email || 'No email'}</div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      <StatusBadge s={r.approval_status} isSuspended={r.is_suspended} />
                      <HiddenBadge hidden={r.hidden_from_customers} />
                    </div>
                  </td>
                  <td>
                    <AstroBadge badge={r.badge} />
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <span className="rate-tag">💬 ₹{r.chat_charge_per_minute || 0}</span>
                      <span className="rate-tag">📞 ₹{r.call_charge_per_minute || 0}</span>
                      <span className="rate-tag">📹 ₹{r.video_charge_per_minute || 0}</span>
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 800, color: 'var(--maroon)' }}>
                      ₹{(r.wallet_balance ?? 0).toLocaleString('en-IN')}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                      {r.is_suspended && (
                        <button
                          type="button"
                          className="btn sm"
                          style={{ background: 'var(--amber)', color: '#fff', padding: '4px 8px', fontSize: '11.5px' }}
                          onClick={() => patch(r.id, { is_suspended: false })}
                        >
                          Unsuspend
                        </button>
                      )}
                      {notesButton(r)}
                      <button type="button" className="btn sm secondary" onClick={() => openEdit(r)}>Edit</button>
                      <ActionMenu items={[
                        r.approval_status !== 'approved' && { label: 'Approve Profile', onClick: () => patch(r.id, { approval_status: 'approved' }) },
                        r.approval_status !== 'rejected' && { label: 'Reject Profile', onClick: () => patch(r.id, { approval_status: 'rejected' }) },
                        { label: r.is_suspended ? 'Unsuspend Account' : 'Suspend Account', onClick: () => patch(r.id, { is_suspended: !r.is_suspended }) },
                        hiddenItem(r),
                        { label: 'Adjust Wallet', onClick: () => { setTopup(r); setAmount(''); } },
                    { label: r.allow_reviews_without_session ? 'Limit reviews to consulted customers' : 'Let anyone review (before first paid call)', onClick: () => patch(r.id, { allow_reviews_without_session: !r.allow_reviews_without_session }) },
                        { label: 'Delete', danger: true, onClick: () => remove(r) },
                      ]} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="btn-group" style={{ marginTop: 20, alignItems: 'center', justifyContent: 'center' }}>
          <button className="btn secondary sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Previous</button>
          <span className="muted" style={{ fontSize: 13, padding: '0 10px' }}>Page {page} of {totalPages}</span>
          <button className="btn secondary sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next →</button>
        </div>
      )}

      {/* Edit Modal */}
      {editing && (
        <Modal title={`Edit ${name(editing)}`} onClose={() => setEditing(null)}>
          <div className="two-col">
            <div className="field">
              <label>First Name</label>
              <input type="text" value={editing.first_name || ''} onChange={(e) => set('first_name', e.target.value)} />
            </div>
            <div className="field">
              <label>Last Name</label>
              <input type="text" value={editing.last_name || ''} onChange={(e) => set('last_name', e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label>Email</label>
            <input type="email" value={editing.email || ''} placeholder="name@example.com" onChange={(e) => set('email', e.target.value)} />
            {editing.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(editing.email.trim()) && (
              <div style={{ color: 'var(--danger, #c0392b)', fontSize: 12, marginTop: 4 }}>
                Not a valid email. Customers will not see this astrologer until it is fixed.
              </div>
            )}
          </div>
          <div className="two-col">
            <div className="field">
              <label>Gender</label>
              <select value={editing.gender || ''} onChange={(e) => set('gender', e.target.value)}>
                <option value="">Not set</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div className="field">
              <label>Experience (years)</label>
              <input type="number" value={editing.experience || ''} onChange={(e) => set('experience', e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label>Languages (comma separated)</label>
            <input type="text" value={editing.languages || ''} placeholder="Hindi, English" onChange={(e) => set('languages', e.target.value)} />
          </div>
          <div className="field">
            <label>Bio</label>
            <textarea rows={4} value={editing.bio || ''} onChange={(e) => set('bio', e.target.value)} />
          </div>
          <ImageField label="Profile photo" value={editing.profile_pic_url || ''} onChange={(v) => set('profile_pic_url', v)} recommendedWidth={500} recommendedHeight={500} />
          <div className="two-col">
            <div className="field">
              <label>Approval Status</label>
              <select value={editing.approval_status} onChange={(e) => set('approval_status', e.target.value)}>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
              </select>
            </div>
            <div className="field">
              <label>Account Status</label>
              <select
                value={editing.is_suspended ? 'suspended' : 'active'}
                onChange={(e) => set('is_suspended', e.target.value === 'suspended')}
                style={{
                  borderColor: editing.is_suspended ? 'var(--crimson)' : undefined,
                  color: editing.is_suspended ? 'var(--crimson)' : undefined,
                  fontWeight: 600,
                }}
              >
                <option value="active">Active (Normal)</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label>Badge</label>
            <select value={editing.badge || ''} onChange={(e) => set('badge', e.target.value || null)}>
              <option value="">None</option>
              <option value="verified">Verified</option>
              <option value="top_rated">Top Rated</option>
              <option value="celebrity">Celebrity</option>
            </select>
          </div>
          <div className="field">
            <label>Reviews</label>
            <select
              value={editing.allow_reviews_without_session ? 'open' : 'session'}
              onChange={(e) => set('allow_reviews_without_session', e.target.value === 'open')}
            >
              <option value="session">After a consultation only (paid session or completed free call)</option>
              <option value="open">Anyone can review, even before their first paid call</option>
            </select>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            <div className="field">
              <label>Chat Rate (₹/m)</label>
              <input type="number" value={editing.chat_charge_per_minute || 0} onChange={(e) => set('chat_charge_per_minute', e.target.value)} />
            </div>
            <div className="field">
              <label>Call Rate (₹/m)</label>
              <input type="number" value={editing.call_charge_per_minute || 0} onChange={(e) => set('call_charge_per_minute', e.target.value)} />
            </div>
            <div className="field">
              <label>Video Rate (₹/m)</label>
              <input type="number" value={editing.video_charge_per_minute || 0} onChange={(e) => set('video_charge_per_minute', e.target.value)} />
            </div>
          </div>
          <div className="field" style={{ marginBottom: 4 }}>
            <label>Original price, shown struck through (display only)</label>
            <small className="muted">
              A marketing "was" price. Customers are still charged the real rate above. Leave empty for no strike.
            </small>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            {[
              ['original_chat_price', 'chat_charge_per_minute', 'Chat was (₹/m)'],
              ['original_call_price', 'call_charge_per_minute', 'Call was (₹/m)'],
              ['original_video_price', 'video_charge_per_minute', 'Video was (₹/m)'],
            ].map(([key, liveKey, label]) => (
              <div className="field" key={key}>
                <label>{label}</label>
                <input
                  type="number"
                  min="0"
                  step="1"
                  placeholder="None"
                  value={editing[key] ?? ''}
                  onChange={(e) => set(key, e.target.value)}
                />
                <OriginalPricePreview original={editing[key]} live={editing[liveKey]} />
              </div>
            ))}
          </div>
          <div className="modal-actions actions">
            <button className="btn secondary" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn" disabled={busy} onClick={saveEdit}>Save Changes</button>
          </div>
        </Modal>
      )}

      {/* Details Modal: everything the astrologer submitted */}
      {viewing && (
        <Modal title={name(viewing)} onClose={() => setViewing(null)} className="modal-xl">
          <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
            <div className="astro-card-avatar" style={{ width: 72, height: 72, fontSize: 28 }}>
              {viewing.profile_pic_url ? (
                <img src={viewing.profile_pic_url} alt="" style={{ width: '100%', height: '100%', borderRadius: 12, objectFit: 'cover' }} />
              ) : (
                (viewing.first_name || 'A').charAt(0).toUpperCase()
              )}
            </div>
            <div>
              <StatusBadge s={viewing.approval_status} isSuspended={viewing.is_suspended} />
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Signed up {fmtDate(viewing.created_at)} · {viewing.phone_number || 'No phone'}</div>
            </div>
            <div className="btn-group" style={{ marginLeft: 'auto' }}>
              <button className={`btn sm ${viewTab !== 'profile' ? '' : 'secondary'}`} onClick={() => setViewTab('consultations')}>📋 Full history</button>
              <button className={`btn sm ${viewTab === 'profile' ? '' : 'secondary'}`} onClick={() => setViewTab('profile')}>👤 Profile</button>
            </div>
          </div>
          {viewTab !== 'profile' ? (
            <AstrologerHistory key={viewing.id + viewTab} astrologerId={viewing.id} initialTab={viewTab} />
          ) : (
          <>
          {missingForCustomers(viewing).length > 0 ? (
            <div style={{ background: 'rgba(192,57,43,0.08)', color: 'var(--crimson)', borderRadius: 8, padding: '10px 12px', fontSize: 13, marginBottom: 16 }}>
              <strong>Hidden from customers</strong> even if approved. Missing: {missingForCustomers(viewing).join(', ')}.
            </div>
          ) : (
            <div style={{ background: 'rgba(16,185,129,0.1)', color: 'var(--emerald)', borderRadius: 8, padding: '10px 12px', fontSize: 13, marginBottom: 16 }}>
              Profile complete. {viewing.approval_status === 'approved' ? 'Customers can see this astrologer.' : 'Will show to customers once approved.'}
            </div>
          )}
          <table className="table" style={{ width: '100%' }}>
            <tbody>
              {[
                ['Phone', viewing.phone_number || '—'],
                ['Email', viewing.email || '—'],
                ['Gender', viewing.gender || '—'],
                ['Experience', viewing.experience ? `${viewing.experience} years` : '—'],
                ['Languages', (Array.isArray(viewing.languages) ? viewing.languages.join(', ') : viewing.languages) || '—'],
                ['Specialties', specialtyNames(viewing).join(', ') || '—'],
                ['Rates', `Chat ₹${viewing.chat_charge_per_minute || 0}/m · Call ₹${viewing.call_charge_per_minute || 0}/m · Video ₹${viewing.video_charge_per_minute || 0}/m`],
                ['Rates set', viewing.charges_locked_at ? fmtDate(viewing.charges_locked_at) : 'Not set by astrologer yet'],
                ['Admin notes', viewing.admin_notes || '—'],
              ].map(([k, v]) => (
                <tr key={k}>
                  <td style={{ fontWeight: 600, width: 130, verticalAlign: 'top' }}>{k}</td>
                  <td style={{ wordBreak: 'break-word' }}>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="field" style={{ marginTop: 16 }}>
            <label>Bio</label>
            <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5 }}>{viewing.bio || 'Not written yet.'}</div>
          </div>
          </>
          )}
          <div className="modal-actions actions">
            <button className="btn secondary" onClick={() => setViewing(null)}>Close</button>
            <button className="btn" onClick={() => { const r = viewing; setViewing(null); openEdit(r); }}>Edit</button>
          </div>
        </Modal>
      )}

      {/* Add Astrologer Modal */}
      {creating && (
        <Modal title="Add Astrologer" onClose={() => setCreating(null)}>
          <div className="field">
            <label>Phone Number *</label>
            <input type="text" value={creating.phone_number} onChange={(e) => setNew('phone_number', e.target.value)} placeholder="e.g. +91 98765 43210" />
          </div>
          <div className="two-col">
            <div className="field">
              <label>First Name *</label>
              <input type="text" value={creating.first_name} onChange={(e) => setNew('first_name', e.target.value)} />
            </div>
            <div className="field">
              <label>Last Name</label>
              <input type="text" value={creating.last_name} onChange={(e) => setNew('last_name', e.target.value)} />
            </div>
          </div>
          <div className="modal-actions actions">
            <button className="btn secondary" onClick={() => setCreating(null)}>Cancel</button>
            <button className="btn" disabled={busy} onClick={saveNew}>Create Astrologer</button>
          </div>
        </Modal>
      )}

      {notesFor && (
        <AstrologerNotesModal
          astrologer={notesFor}
          name={name(notesFor)}
          legacyNote={notesFor.admin_notes}
          onClose={() => setNotesFor(null)}
          onCountChange={(id, n) => setNoteCounts((c) => ({ ...c, [id]: n }))}
        />
      )}

      {/* Adjust Wallet Modal */}
      {topup && (
        <Modal title={`Adjust Wallet: ${name(topup)}`} onClose={() => setTopup(null)}>
          <p className="muted" style={{ margin: '0 0 16px' }}>Current balance: ₹{(topup.wallet_balance ?? 0).toLocaleString('en-IN')}</p>
          <div className="field">
            <label>Amount (₹) — positive to credit, negative to debit</label>
            <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 500 or -200" autoFocus />
          </div>
          <div className="modal-actions actions">
            <button className="btn secondary" onClick={() => setTopup(null)}>Cancel</button>
            <button className="btn" disabled={busy || !amount} onClick={submitTopup}>Update Wallet</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
