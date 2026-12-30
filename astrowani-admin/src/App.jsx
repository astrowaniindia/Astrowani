import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Blogs from './pages/Blogs';
import Banners from './pages/Banners';
import Thoughts from './pages/Thoughts';
import Categories from './pages/Categories';
import Astrologers from './pages/Astrologers';
import Customers from './pages/Customers';
import Sessions from './pages/Sessions';
import Remedies from './pages/Remedies';
import WaniShop from './pages/WaniShop';
import Store from './pages/Store';
import StoreProducts from './pages/StoreProducts';
import Orders from './pages/Orders';
import Gifts from './pages/Gifts';
import LiveAarti from './pages/LiveAarti';
import AstroServices from './pages/AstroServices';
import Live from './pages/Live';
import Moderation from './pages/Moderation';
import SessionFlags from './pages/SessionFlags';
import CallRecordings from './pages/CallRecordings';
import VoiceNotes from './pages/VoiceNotes';
import OfferGuard from './pages/OfferGuard';
import Referrals from './pages/Referrals';
import PujaBookings from './pages/PujaBookings';
import PanditApplications from './pages/PanditApplications';
import PujaOverview from './pages/puja-analytics/Overview';
import PujaFunnel from './pages/puja-analytics/Funnel';
import PujaPujas from './pages/puja-analytics/Pujas';
import PujaSources from './pages/puja-analytics/Sources';
import PujaCustomers from './pages/puja-analytics/Customers';
import RechargeOffers from './pages/RechargeOffers';
import Missed from './pages/Missed';
import Withdrawals from './pages/Withdrawals';
import Reports from './pages/Reports';
import AdminWallet from './pages/AdminWallet';
import NewSignupFlow from './pages/NewSignupFlow';
import Reviews from './pages/Reviews';
import PlatformReviews from './pages/PlatformReviews';
import NewEntries from './pages/NewEntries';
import Notifications from './pages/Notifications';
import NotificationCenter from './pages/NotificationCenter';
import ReferralPopup from './pages/ReferralPopup';
import AppPrompts from './pages/AppPrompts';
import Leaderboard from './pages/Leaderboard';
import Analytics from './pages/Analytics';
import BirdEye from './pages/BirdEye';
import BirdEyeFreeCall from './pages/BirdEyeFreeCall';
import BirdEyeFreeChat from './pages/BirdEyeFreeChat';
import PaymentFailures from './pages/PaymentFailures';
import MakeBusy from './pages/MakeBusy';
import Support from './pages/Support';
import SupportInbox from './pages/SupportInbox';
import FreeBotChat from './pages/FreeBotChat';
import FreeCallBookings from './pages/FreeCallBookings';
import FreeCallInstant from './pages/FreeCallInstant';
import GuideAvatar from './pages/GuideAvatar';
import QrCodes from './pages/QrCodes';
import Security from './pages/Security';
import Acquisition from './pages/Acquisition';
import WebsiteAnalytics from './pages/WebsiteAnalytics';
import WebsiteHeatmap from './pages/WebsiteHeatmap';
import Audience from './pages/Audience';

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="bird-eye" element={<BirdEye />} />
        <Route path="bird-eye-free-call" element={<BirdEyeFreeCall />} />
        <Route path="bird-eye-free-chat" element={<BirdEyeFreeChat />} />
        <Route path="payment-failures" element={<PaymentFailures />} />
        <Route path="make-busy" element={<MakeBusy />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="blogs" element={<Blogs />} />
        <Route path="banners" element={<Banners />} />
        <Route path="thoughts" element={<Thoughts />} />
        <Route path="categories" element={<Categories />} />
        <Route path="remedies" element={<Remedies />} />
        <Route path="wani-shop" element={<WaniShop />} />
        <Route path="store" element={<Store />} />
        <Route path="store-products" element={<StoreProducts />} />
        <Route path="orders" element={<Orders />} />
        <Route path="gifts" element={<Gifts />} />
        <Route path="live-aarti" element={<LiveAarti />} />
        <Route path="astro-services" element={<AstroServices />} />
        <Route path="live" element={<Live />} />
        <Route path="moderation" element={<Moderation />} />
        <Route path="session-flags" element={<SessionFlags />} />
        <Route path="call-recordings" element={<CallRecordings />} />
        <Route path="voice-notes" element={<VoiceNotes />} />
        <Route path="offer-guard" element={<OfferGuard />} />
        <Route path="puja-bookings" element={<PujaBookings key="bookings" view="bookings" />} />
        <Route path="puja-referrals" element={<PujaBookings key="referrals" view="referrals" />} />
        <Route path="puja-reviews" element={<PujaBookings key="reviews" view="reviews" />} />
        <Route path="puja-waitlist" element={<PujaBookings key="waitlist" view="waitlist" />} />
        <Route path="pandit-applications" element={<PanditApplications />} />
        {/* Puja Analytics: Website and App, never mixed (src/pages/puja-analytics/). */}
        <Route path="puja-web-overview" element={<PujaOverview key="web-overview" surface="website" />} />
        <Route path="puja-web-funnel" element={<PujaFunnel key="web-funnel" surface="website" />} />
        <Route path="puja-web-pujas" element={<PujaPujas key="web-pujas" surface="website" />} />
        <Route path="puja-web-sources" element={<PujaSources key="web-sources" surface="website" />} />
        <Route path="puja-web-customers" element={<PujaCustomers key="web-customers" surface="website" />} />
        <Route path="puja-app-overview" element={<PujaOverview key="app-overview" surface="app" />} />
        <Route path="puja-app-funnel" element={<PujaFunnel key="app-funnel" surface="app" />} />
        <Route path="puja-app-pujas" element={<PujaPujas key="app-pujas" surface="app" />} />
        <Route path="puja-app-sources" element={<PujaSources key="app-sources" surface="app" />} />
        <Route path="puja-app-customers" element={<PujaCustomers key="app-customers" surface="app" />} />
        <Route path="recharge-offers" element={<RechargeOffers />} />
        <Route path="missed" element={<Missed />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="notification-center" element={<NotificationCenter />} />
        <Route path="referral-popup" element={<ReferralPopup />} />
        <Route path="referrals" element={<Referrals />} />
        <Route path="app-prompts" element={<AppPrompts />} />
        <Route path="withdrawals" element={<Withdrawals />} />
        <Route path="reports" element={<Reports />} />
        <Route path="admin-wallet" element={<AdminWallet />} />
        <Route path="new-signup-flow" element={<NewSignupFlow />} />
        <Route path="support-inbox" element={<SupportInbox />} />
        <Route path="support" element={<Support />} />
        <Route path="new-entries" element={<NewEntries />} />
        <Route path="new-astrologers" element={<NewEntries />} />
        <Route path="astrologers" element={<Astrologers />} />
        <Route path="reviews" element={<Reviews />} />
        <Route path="platform-reviews" element={<PlatformReviews />} />
        <Route path="leaderboard" element={<Leaderboard />} />
        <Route path="customers" element={<Customers />} />
        <Route path="sessions" element={<Sessions />} />
        <Route path="free-bot-chat" element={<FreeBotChat />} />
        <Route path="free-call-bookings" element={<FreeCallBookings />} />
        <Route path="free-call-instant" element={<FreeCallInstant />} />
        {/* The settings used to be their own page; they now live inside the offer they
            belong to. Kept as a redirect so old links and bookmarks still land. */}
        <Route path="free-call-settings" element={<Navigate to="/free-call-bookings" replace />} />
        <Route path="guide-avatar" element={<GuideAvatar />} />
        <Route path="qr-codes" element={<QrCodes />} />
        <Route path="security" element={<Security />} />
        <Route path="acquisition" element={<Acquisition />} />
        <Route path="website-analytics" element={<WebsiteAnalytics />} />
        <Route path="website-heatmap" element={<WebsiteHeatmap />} />
        <Route path="audience" element={<Audience />} />
      </Route>
    </Routes>
  );
}
