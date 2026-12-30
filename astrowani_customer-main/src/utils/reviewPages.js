// "What Our Clients Say" on Home: reviews arrive a page at a time
// (GET /api/reviews/astrologers/reviews?limit=&offset=). Shared by Home.js and
// homePreload.js so the two cannot read the response differently.

export const REVIEW_PAGE = 20;

// The paged response is {items, nextOffset, hasMore}. A bare ARRAY is the old
// response shape -- a backend not yet carrying the paged mode -- so it is shown
// as it is, with nothing more to load, rather than treated as an error.
export function readReviewPage(data) {
  if (Array.isArray(data)) {
    return {items: data, nextOffset: data.length, hasMore: false};
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  const nextOffset = Number.isFinite(data?.nextOffset) ? data.nextOffset : 0;
  return {items, nextOffset, hasMore: data?.hasMore === true};
}

// Stable identity for a card: the review's own id, or the admin platform
// review's id. Used to drop a review that shows up on two pages.
export function reviewKey(r) {
  if (!r) return '';
  if (r.reviewId) return `r:${r.reviewId}`;
  if (r.platformReviewId) return `p:${r.platformReviewId}`;
  return `${r.createdAt || ''}|${r.user?.firstName || ''}|${(r.comment || '').slice(0, 40)}`;
}
