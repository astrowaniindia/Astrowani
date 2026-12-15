// Book a Pandit: the app side of astrowani-backend/src/pujaBookingRoutes.js.
//
// A booking is a REQUEST, not a sale: nothing is charged. Our team calls the
// customer, assigns a pandit and agrees the price; the customer pays the pandit
// after the puja. There is deliberately NO cancel call here: a customer can never
// cancel a puja booking, only the team can, from the admin (owner's rule).
import AsyncStorage from '@react-native-async-storage/async-storage';
import Instance from './ApiCall';
import FALLBACK from '../screens/Puja/pujaCatalogFallback';

async function authHeader() {
  const token = await AsyncStorage.getItem('token');
  return { headers: { Authorization: `Bearer ${token}` } };
}

// The server's reply for a 4xx, or a generic line for a network failure.
function errorFrom(err, fallback) {
  const data = err?.response?.data;
  const e = new Error(data?.message || fallback);
  e.code = data?.code || null;
  e.field = data?.field || null;
  e.status = err?.response?.status || null;
  return e;
}

let cached = null;

/** The live catalogue, or the bundled copy if the network fails. Never throws. */
export async function getPujaCatalog() {
  if (cached) return cached;
  try {
    const res = await Instance.get('/api/puja/catalog');
    if (res?.data?.success && res.data.catalog?.pujas?.length) {
      cached = res.data.catalog;
      return cached;
    }
  } catch (_) {
    // fall through to the bundled copy
  }
  return FALLBACK;
}

/** Send a booking request. Rejects with the server's message on failure. */
export async function createPujaBooking(body) {
  try {
    const res = await Instance.post('/api/puja/bookings', { ...body, source: 'app' }, await authHeader());
    if (!res?.data?.success) throw new Error(res?.data?.message || 'Could not send the request');
    return res.data.booking;
  } catch (err) {
    if (err?.response) throw errorFrom(err, 'Could not send the request');
    throw err;
  }
}

/** The customer's own bookings, newest first. Rejects on failure. */
export async function listMyPujaBookings() {
  try {
    const res = await Instance.get('/api/puja/bookings', await authHeader());
    return res?.data?.bookings || [];
  } catch (err) {
    throw errorFrom(err, 'Could not load your bookings');
  }
}

/** "Notify me" for a city or country that is not open yet. */
export async function joinPujaWaitlist({ kind, place, placeName, puja, source: 'app' }) {
  try {
    const res = await Instance.post('/api/puja/waitlist', { kind, place, placeName, puja }, await authHeader());
    return res?.data;
  } catch (err) {
    throw errorFrom(err, 'Could not save that');
  }
}

/**
 * Real ratings for one puja (only completed bookings can be rated, and the team can
 * hide one). Returns { count, average, reviews } or null. Never throws: a puja page
 * simply shows no reviews block when this fails.
 */
export async function getPujaReviews(slug) {
  try {
    const res = await Instance.get('/api/puja/reviews', { params: { puja: slug } });
    return res?.data?.success ? res.data : null;
  } catch (_) {
    return null;
  }
}

/** Rate one of the customer's own COMPLETED pujas. Rating again updates it. */
export async function ratePujaBooking(bookingId, { rating, comment }) {
  try {
    const res = await Instance.post(`/api/puja/bookings/${encodeURIComponent(bookingId)}/review`, { rating, comment }, await authHeader());
    if (!res?.data?.success) throw new Error(res?.data?.message || 'Could not save that');
    return res.data.review;
  } catch (err) {
    if (err?.response) throw errorFrom(err, 'Could not save that');
    throw err;
  }
}

/**
 * The customer's share-and-get-a-gift card: { code, link, referrals }, or null.
 * Never throws: the bookings list must never fail because of the referral card.
 */
export async function getMyPujaReferrals() {
  try {
    const res = await Instance.get('/api/puja/referrals/me', await authHeader());
    return res?.data?.success ? res.data : null;
  } catch (_) {
    return null;
  }
}
