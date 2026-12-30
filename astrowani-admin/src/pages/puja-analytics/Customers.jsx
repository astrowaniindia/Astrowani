// Puja Analytics, Customers & Ratings: who books, whether they come back, what they
// think, and whether they share. One surface at a time.
import { Screen, Tile, Panel, Table, Bars, grid, num, pct, n0 } from './shared';

const REFERRAL = { pending: 'Friend booked, puja not done yet', earned: 'Gift earned', gift_sent: 'Gift sent', void: 'Cancelled' };

export default function Customers({ surface }) {
  return (
    <Screen surface={surface} screen="customers">
      {(d) => {
        const e = d.engagement || {};
        return (
          <>
            <div style={grid(175)}>
              <Tile label="Customers who booked" value={num(d.customers)} accent="#d97706" />
              <Tile label="New to Astrowani" value={num(d.newToAstrowani)} accent="#15803d" sub="account made for this puja" />
              <Tile label="Already our customers" value={num(d.alreadyAstrologyCustomers)} accent="#2563eb" sub="had an account before" />
              <Tile label="Booked again" value={num(d.returning)} accent="#7c3aed" sub={d.customers ? `${pct(d.returning / d.customers)} of customers` : ''} />
              <Tile label="Average rating" value={d.ratings.average != null ? `${(Math.round(d.ratings.average * 10) / 10).toFixed(1)} ★` : '—'} accent="#ca8a04" sub={`${num(d.ratings.count)} reviews · ${pct(d.ratings.ratedShare)} of completed`} />
              <Tile label="Opened My Pujas" value={n0(e.viewedBookings)} accent="#64748b" sub="people" />
              <Tile label="Opened puja photos" value={n0(e.openedPhotos)} accent="#0f766e" sub="people" />
              <Tile label="Shared their code" value={n0(e.shares)} accent="#15803d" sub="times" />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 12, marginBottom: 12 }}>
              <Panel title="Ratings"><Bars rows={d.ratings.distribution.map((r) => ({ key: `${r.stars} ★`, count: r.count }))} colour="#ca8a04" /></Panel>
              <Panel title="Bookings per customer"><Bars rows={d.bookingsPerCustomer.map((r) => ({ ...r, key: r.key === '1' ? '1 booking' : `${r.key} bookings` }))} colour="#7c3aed" /></Panel>
              <Panel title="Referral gifts"><Bars rows={d.referrals.map((r) => ({ ...r, key: REFERRAL[r.key] || r.key }))} colour="#15803d" empty="No referrals in this period." /></Panel>
              <Panel title="How codes were shared"><Bars rows={e.sharesBy} colour="#15803d" empty="No shares in this period." /></Panel>
            </div>

            <Panel title="Latest reviews">
              <Table columns={[
                { key: 'rating', label: 'Stars', render: (r) => '★'.repeat(r.rating) },
                { key: 'puja', label: 'Puja' },
                { key: 'city', label: 'City' },
                { key: 'name', label: 'Name' },
                { key: 'comment', label: 'Comment', render: (r) => r.comment || <span className="muted">No comment</span> },
                { key: 'hidden', label: 'Shown', render: (r) => (r.hidden ? <span className="muted">Hidden</span> : 'Yes') },
              ]} rows={d.ratings.latest} empty="No reviews in this period." />
            </Panel>
          </>
        );
      }}
    </Screen>
  );
}
