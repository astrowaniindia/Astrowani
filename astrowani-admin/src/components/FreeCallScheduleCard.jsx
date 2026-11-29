import { useEffect, useState } from 'react';
import client from '../api/client';

/**
 * Daily automatic switch-on of the astrologers' free-call switch.
 * Backend: astrowani-backend/src/freeCallSchedule.js.
 */
export default function FreeCallScheduleCard() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const apply = (d) => { setData(d); setForm(d.config); setError(''); };

  useEffect(() => {
    client.get('/api/admin/free-call-schedule')
      .then(({ data: d }) => apply(d))
      .catch((e) => setError(e.response?.data?.message || 'Could not load the schedule.'));
  }, []);

  if (!form) return error ? <div className="card" style={{ marginBottom: 20 }}>{error}</div> : null;

  const list = data.astrologers;
  const chosen = new Set(form.astrologerIds);
  const covered = list.filter((a) => !a.blocked && (form.scope === 'all' || chosen.has(a.id)));
  const offNow = covered.filter((a) => !a.switchedOn).length;
  const set = (patch) => { setForm({ ...form, ...patch }); setNote(''); };

  const send = async (request, done) => {
    setBusy(true);
    setNote('');
    try {
      const { data: d } = await request();
      apply(d);
      setNote(done(d));
    } catch (e) {
      setError(e.response?.data?.message || 'Could not do that. Please try again.');
    }
    setBusy(false);
  };

  const save = () => send(
    () => client.put('/api/admin/free-call-schedule', form),
    (d) => (d.config.enabled ? `Saved. Runs every day at ${d.config.time} India time.` : 'Saved. The daily switch-on is off.'),
  );

  const runNow = () => {
    if (!window.confirm(`Switch the free call ON for ${offNow} astrologer(s) now?\n\nThey cannot switch it off themselves until they have completed the minimum number of free calls.`)) return;
    send(
      () => client.post('/api/admin/free-call-schedule/run', form),
      (d) => `Switched on for ${d.switchedOnNow} astrologer(s).`,
    );
  };

  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <h3 style={{ margin: '0 0 4px', fontSize: 16, fontWeight: 800 }}>⏰ Switch free calls on automatically</h3>
      <p className="muted" style={{ margin: '0 0 14px', fontSize: 12.5 }}>
        For astrologers who forget. Every day at this time their free-call switch is turned on. It does not put
        anyone online: customers still only see astrologers whose app is online.
      </p>

      <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', marginBottom: 12 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          Switch on every day
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          at
          <input type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} style={{ width: 140 }} />
          India time
        </label>
      </div>

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginBottom: 10 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="radio" name="fc-scope" style={{ width: 'auto' }} checked={form.scope === 'all'} onChange={() => set({ scope: 'all' })} />
          All my free-call astrologers ({list.filter((a) => !a.blocked).length})
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="radio" name="fc-scope" style={{ width: 'auto' }} checked={form.scope === 'some'} onChange={() => set({ scope: 'some' })} />
          Only the ones I tick
        </label>
      </div>

      {form.scope === 'some' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 6, maxHeight: 280, overflowY: 'auto', marginBottom: 12, padding: 10, border: '1px solid #e5e7eb', borderRadius: 10 }}>
          {list.map((a) => (
            <label key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, opacity: a.blocked ? 0.5 : 1 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                disabled={!!a.blocked}
                checked={chosen.has(a.id)}
                onChange={(e) => set({
                  astrologerIds: e.target.checked ? [...form.astrologerIds, a.id] : form.astrologerIds.filter((id) => id !== a.id),
                })}
              />
              <span>
                {a.name}
                <span className="muted"> · {a.blocked || (a.switchedOn ? 'switch ON' : 'switch OFF')}</span>
              </span>
            </label>
          ))}
        </div>
      )}

      <p style={{ margin: '0 0 12px', fontSize: 13 }}>
        <strong>{covered.length}</strong> covered · <strong>{offNow}</strong> have the switch OFF right now
      </p>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="button" className="btn" disabled={busy} onClick={save}>Save schedule</button>
        <button type="button" className="btn secondary" disabled={busy || offNow === 0} onClick={runNow}>Switch on now</button>
        {note && <span style={{ color: '#15803d', fontWeight: 600, fontSize: 13 }}>{note}</span>}
        {error && <span style={{ color: '#b91c1c', fontWeight: 600, fontSize: 13 }}>{error}</span>}
      </div>

      {data.lastRunAt && (
        <p className="muted" style={{ margin: '10px 0 0', fontSize: 12 }}>
          Last automatic run: {new Date(data.lastRunAt).toLocaleString('en-IN')} · switched on {data.lastCount}
        </p>
      )}
    </div>
  );
}
