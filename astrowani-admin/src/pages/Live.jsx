import { useEffect, useState, useCallback } from 'react';
import client from '../api/client';

export default function Live() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);

  // Live Aarti / Pooja — a YouTube URL embedded in-app at the very bottom of the
  // customer Home screen (before "What Our Clients Say"). This is unrelated to the
  // in-app astrologer broadcasts below (different feature entirely — a fixed
  // YouTube stream vs. an astrologer going live via WebRTC) but lives on this page
  // because "Live" is where an admin naturally looks for it. Empty = section
  // hidden entirely, no placeholder shown. Same app_settings key/value pattern as
  // the banner rotation interval on the Banners page.
  const [liveAartiUrl, setLiveAartiUrl] = useState('');
  const [liveAartiBusy, setLiveAartiBusy] = useState(false);

  // Live features (backend: src/liveExtras.js). Stored as JSON in app_settings; the
  // backend reads them through a 60-second cache.
  //   live_question_price  paid public question on a live, 50/50 with the astrologer
  //   live_alerts          "X is live now" pushes to followers / all customers
  const [question, setQuestion] = useState({ enabled: true, price: 21 });
  const [alerts, setAlerts] = useState({ followers: true, allCustomers: true, allCooldownHours: 3, allPerDay: 4 });
  const [liveCfgBusy, setLiveCfgBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await client.get('/api/admin/live');
      setRows(data.data || []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
    // Independent of the live-sessions list — a failure here (e.g. app_settings
    // not yet migrated) must not block the broadcasts table from rendering.
    try {
      const settingsRes = await client.get('/api/admin/settings');
      setLiveAartiUrl(settingsRes.data.settings?.live_aarti_youtube_url || '');
      const parse = (raw) => { try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; } };
      const q = parse(settingsRes.data.settings?.live_question_price);
      if (q !== null) {
        setQuestion(typeof q === 'number'
          ? { enabled: q > 0, price: q > 0 ? q : 21 }
          : { enabled: q.enabled !== false, price: Number(q.price) > 0 ? Number(q.price) : 21 });
      }
      const a = parse(settingsRes.data.settings?.live_alerts);
      if (a && typeof a === 'object') {
        setAlerts((prev) => ({
          followers: a.followers !== false,
          allCustomers: a.allCustomers !== false,
          allCooldownHours: Number.isFinite(Number(a.allCooldownHours)) ? Number(a.allCooldownHours) : prev.allCooldownHours,
          allPerDay: Number.isFinite(Number(a.allPerDay)) ? Number(a.allPerDay) : prev.allPerDay,
        }));
      }
    } catch (e) {
      console.error('load settings failed (run app_settings_schema.sql):', e.message);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 10000); // refresh active streams every 10s
    return () => clearInterval(t);
  }, [load]);

  const stop = async (r) => {
    if (!confirm(`Force-stop ${r.astrologerName}'s live stream?`)) return;
    await client.post(`/api/admin/live/${r.id}/stop`);
    await load();
  };

  const saveLiveAarti = async () => {
    setLiveAartiBusy(true);
    try {
      await client.patch('/api/admin/settings', { key: 'live_aarti_youtube_url', value: liveAartiUrl.trim() });
      alert(liveAartiUrl.trim() ? 'Live Aarti stream saved — it will appear on Home shortly.' : 'Live Aarti stream cleared — the section is now hidden on Home.');
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setLiveAartiBusy(false); }
  };

  const saveLiveCfg = async () => {
    const price = Number(question.price);
    if (!(price >= 1 && price <= 5000)) { alert('Question price must be between 1 and 5000.'); return; }
    setLiveCfgBusy(true);
    try {
      await client.patch('/api/admin/settings', { key: 'live_question_price', value: JSON.stringify({ enabled: question.enabled, price }) });
      await client.patch('/api/admin/settings', {
        key: 'live_alerts',
        value: JSON.stringify({
          followers: alerts.followers,
          allCustomers: alerts.allCustomers,
          allCooldownHours: Number(alerts.allCooldownHours) || 0,
          allPerDay: Number(alerts.allPerDay) || 0,
        }),
      });
      alert('Saved. Takes effect within a minute.');
    } catch (e) { alert(e.response?.data?.message || e.message); }
    finally { setLiveCfgBusy(false); }
  };

  return (
    <div>
      <div className="row-between" style={{ marginBottom: 18 }}>
        <h1 className="page-title" style={{ margin: 0 }}>Live Streams</h1>
        <button className="btn secondary" onClick={load}>Refresh</button>
      </div>

      {/* Live Aarti / Pooja stream — a YouTube URL embedded in-app at the very
          bottom of the customer Home screen, before "What Our Clients Say".
          Empty = section hidden entirely, no placeholder shown. */}
      <div className="card" style={{ marginBottom: 18, display: 'flex', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div className="field" style={{ margin: 0, minWidth: 320, flex: 1 }}>
          <label>Live Aarti / Pooja — YouTube URL</label>
          <input
            type="text"
            placeholder="https://www.youtube.com/watch?v=... or a live stream link"
            value={liveAartiUrl}
            onChange={(e) => setLiveAartiUrl(e.target.value)}
          />
        </div>
        <button className="btn" onClick={saveLiveAarti} disabled={liveAartiBusy}>
          {liveAartiBusy ? 'Saving…' : 'Save'}
        </button>
        {liveAartiUrl && (
          <button className="btn secondary" disabled={liveAartiBusy} onClick={() => { setLiveAartiUrl(''); }}>
            Clear
          </button>
        )}
        <span className="muted" style={{ width: '100%' }}>
          Plays in-app on the customer Home screen, right above the reviews section. Leave empty
          (and hit Save) to hide the section — nothing shows when there's no video/pooja live.
          Clicking "Clear" only clears the field here; click Save to actually apply it.
        </span>
      </div>

      <div className="card" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Live features</h3>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={question.enabled} onChange={(e) => setQuestion({ ...question, enabled: e.target.checked })} />
            Paid questions on a live
          </label>
          <div className="field" style={{ margin: 0, width: 160 }}>
            <label>Question price (₹)</label>
            <input type="number" min={1} max={5000} value={question.price} onChange={(e) => setQuestion({ ...question, price: e.target.value })} />
          </div>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          A customer pays this to pin a question on the live. Half goes to the astrologer, half to
          the platform wallet, like gifts. Hidden on iPhone.
        </p>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 12 }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={alerts.followers} onChange={(e) => setAlerts({ ...alerts, followers: e.target.checked })} />
            Tell followers when an astrologer goes live
          </label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={alerts.allCustomers} onChange={(e) => setAlerts({ ...alerts, allCustomers: e.target.checked })} />
            Tell all customers
          </label>
          <div className="field" style={{ margin: 0, width: 200 }}>
            <label>Same astrologer at most every (hours)</label>
            <input type="number" min={0} max={72} value={alerts.allCooldownHours} onChange={(e) => setAlerts({ ...alerts, allCooldownHours: e.target.value })} />
          </div>
          <div className="field" style={{ margin: 0, width: 200 }}>
            <label>All-customer alerts per day (max)</label>
            <input type="number" min={0} max={50} value={alerts.allPerDay} onChange={(e) => setAlerts({ ...alerts, allPerDay: e.target.value })} />
          </div>
          <button className="btn" onClick={saveLiveCfg} disabled={liveCfgBusy}>{liveCfgBusy ? 'Saving…' : 'Save'}</button>
        </div>
        <p className="muted" style={{ marginTop: 6 }}>
          Sent through the Notification Center, so quiet hours, opt-outs and the daily cap apply.
          When an all-customer alert is not allowed (too soon, or the daily limit is reached),
          followers are told instead.
        </p>
      </div>

      <h3 style={{ marginBottom: 4 }}>In-app astrologer broadcasts</h3>
      <p className="muted" style={{ marginTop: -2, marginBottom: 16 }}>
        Astrologers currently broadcasting live (WebRTC, not the YouTube stream above). Use Stop
        to immediately end a stream (both vendor and viewers are dropped).
      </p>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Astrologer</th><th>Title</th><th>Viewers</th><th>Gifts (₹)</th><th>Started</th><th></th></tr></thead>
          <tbody>
            {loading && <tr><td colSpan={6} className="empty">Loading…</td></tr>}
            {!loading && rows.length === 0 && <tr><td colSpan={6} className="empty">No live streams right now.</td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <span className="badge red" style={{ marginRight: 8 }}>● LIVE</span>
                  {r.astrologerName}
                </td>
                <td className="muted">{r.title || '—'}</td>
                <td>{r.viewerCount}</td>
                <td><b>{r.totalGiftAmount}</b></td>
                <td className="muted">{r.startedAt ? new Date(r.startedAt).toLocaleTimeString() : '—'}</td>
                <td><button className="btn danger sm" onClick={() => stop(r)}>Stop</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
