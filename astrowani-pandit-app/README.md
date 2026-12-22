# Pandit Partner (pandit iPhone app)

A new app, written from scratch, for the pandits who perform the pujas customers book.

- Sign in with mobile + OTP (`/api/users/mobile-otp-request`, then `/api/pandit/auth/verify`:
  a pandit token, never a customer account).
- Register: name, city, languages, pujas performed, experience, introduction. The account
  waits for the team's approval (pending / rejected / on hold screen).
- **Pujas tab**: New (assigned, to accept), Upcoming (confirmed), Done.
  A puja shows the family, a call button, the address with Open in Maps, samagri, notes.
  Accept = fix the date, time and agreed price (the booking becomes Confirmed and the
  family is told). Decline sends it back to the team. Mark done on or after the date.
- **Profile tab**: "Taking new pujas" switch, edit profile, Terms, Privacy, sign out,
  delete account.

Backend: `astrowani-backend/src/panditRoutes.js` and `sql/pandits.sql` (**applied to production 2026-12-22**; before that,
until it is, every pandit route answers 503 "not open yet"). Checks:
`node --env-file=.env scripts/panditRoutesCheck.js`.

Bundle id `com.astrowani.panditpartner`, iPhone only, Expo SDK 56. No App Store record exists yet.
