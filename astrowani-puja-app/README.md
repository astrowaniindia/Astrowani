# Book a Pandit (customer iPhone app)

A new app, written from scratch, for booking a pandit for a puja. It works the same way as
the website's puja booking (`astrowani-website/aw/puja-booking.js`) and uses the same
server routes and the same customer account.

- **Pujas tab**: every puja, grouped, with native search. Each puja page: what it is,
  what is included, how it is done, questions, and Book.
- **Booking** (a sheet): 1 Your details (mobile + OTP inline, name, language),
  2 Puja details (puja, samagri, date or "Pandit Ji decides", time, notes),
  3 Address (saved addresses or a new one, or country + city for online), summary, confirm.
  Places that are not open show "Coming soon" and Notify me. Nothing is paid in the app.
- **My Pujas**: status of each request, the time the pandit fixed, photos once shared,
  rating after completion. Customers cannot cancel (owner's rule).
- **Account**: invite link, places waited for, Terms, Privacy, sign out, delete account.

No word about kundli, horoscopes or astrology appears in this app. `scripts/syncCatalog.js`
copies the puja text from the website and drops every sentence that has one, and refuses
to write the file if any remains.

## Commands
    npm install
    node scripts/syncCatalog.js            # after the website's puja-content.js changes
    node scripts/syncCatalog.js --check
    npx expo export --platform ios         # compile check
    eas build -p ios --profile production  # needs the owner's Apple account

Bundle id `com.astrowani.pujabooking`, iPhone only, Expo SDK 56. No App Store record exists yet.
