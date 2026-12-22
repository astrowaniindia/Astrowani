# Pandit Partner (pandit iPhone app)

A new app, written from scratch, for the pandits who perform the pujas customers book.

- Sign in with mobile + OTP: the same account as the website's "Join as a Pandit" page.
- Apply: the SAME application as the website (photo, name, gothra, jaati, languages,
  experience, where they live, cities, online, pujas, introduction), sent to
  `POST /api/pandit/applications` and marked source `app`. The team reviews it on
  **Admin -> Pandit Applications**; only an APPROVED application opens the pujas.
  Assigning stays on Admin -> Puja Bookings (type the pandit's phone).
- **Pujas tab**: New (assigned, to accept), Upcoming (confirmed), Done.
  A puja shows the family, a call button, the address with Open in Maps, samagri, notes.
  Accept = fix the date, time and agreed price (the booking becomes Confirmed and the
  family is told). Decline sends it back to the team. Mark done on or after the date.
- **Profile tab**: "Taking new pujas" switch, the application, Terms, Privacy, sign out,
  delete account (removes the application, hands upcoming pujas back, deletes the account).

Backend: `astrowani-backend/src/panditRoutes.js` on top of `src/panditApplications.js`;
database change `sql/pandit_app_on_applications.sql`. Checks:
`node --env-file=.env scripts/panditRoutesCheck.js`.

Bundle id `com.astrowani.panditpartner`, iPhone only, Expo SDK 56. No App Store record exists yet.
