import React, { useState, useCallback, useContext } from 'react';
import { View, Text, TouchableOpacity, FlatList, StyleSheet, ActivityIndicator, Modal, TextInput, Alert, RefreshControl } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Ionicons from 'react-native-vector-icons/Ionicons';
import Instance from '../../api/ApiCall';
import { COLORS } from '../../Theme/Colors';
import { LanguageContext } from '../../context/LanguageContext';
import { showStatusPopup } from '../../components/StatusPopup';

// Payout policy, mirrored from the backend's own MIN_WITHDRAWAL_AMOUNT
// (POST /vendor/wallet/withdraw), which is the actual enforcement.
const MIN_WITHDRAWAL_AMOUNT = 2000;

const STATUS_COLORS = {
  pending: '#F5A623',
  approved: '#2196F3',
  paid: '#4CAF50',
  rejected: '#D32F2F',
};

// Same icon language as SessionHistory.js so a vendor sees the same call-type visuals in
// both places — a "Chat with Ansh Sharma" row here should look like the chat tab there.
const CALL_TYPE_ICONS = {
  chat: { name: 'chatbubble', color: '#5C6BC0', labelKey: 'report.typeChat' },
  audio: { name: 'call', color: '#2E7D32', labelKey: 'report.typeCall' },
  voice: { name: 'call', color: '#2E7D32', labelKey: 'report.typeCall' },
  video: { name: 'videocam', color: '#6A1B9A', labelKey: 'report.typeVideo' },
};

// Exact date AND time — the vague date-only stamp this replaced was the #1 complaint
// ("not the exact time was written, I was very confused when did I get this amount").
const formatDateTime = (iso) => {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  });
};

export default function Wallet() {
  const navigation = useNavigation();
  const { t } = useContext(LanguageContext);
  const [balance, setBalance] = useState(null);
  const [hasPayoutDetails, setHasPayoutDetails] = useState(true);
  const [transactions, setTransactions] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [amount, setAmount] = useState('');
  // Recent Transactions used to sit BELOW the entire Withdrawal Requests list — with
  // enough withdrawal history that pushed it far down the screen, hard to find (reported
  // 2026-08-08). Split into tabs so each list gets its own dedicated scroll area instead
  // of competing for space in one long column.
  const [activeTab, setActiveTab] = useState('transactions');

  const fetchWallet = async () => {
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) return;

      // Via the backend, not direct `astrologers`/`vendor_wallet_transactions` reads —
      // neither is in the anon grant (bank details and wallet_balance are excluded from
      // astrologers' SELECT grant; vendor_wallet_transactions gets no grant at all). See
      // DATABASE_HARDENING_HANDOFF.md §3.1/§3.2.
      const walletRes = await Instance.get('/api/vendor/wallet', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (walletRes.data?.success) {
        const w = walletRes.data.data;
        setBalance(w.wallet_balance ?? 0);
        const hasBank = w.bank_account_holder && w.bank_account_number && w.bank_ifsc;
        setHasPayoutDetails(!!(hasBank || w.upi_id));
        setTransactions((w.transactions || []).map(t => ({
          id: t.id,
          description: t.description || 'Consultation Earning',
          isCredit: t.type === 'credit',
          amount: t.amount,
          dateTime: formatDateTime(t.created_at),
          customerName: t.customerName || null,
          callType: t.callType || null,
          // A consultation arrives as ONE entry covering the whole session (the backend
          // folds the per-minute rows — src/sessionFolding.js), with the session's real
          // start/end so this can show the span instead of just when the last minute
          // happened to bill. Non-session rows (gifts, withdrawals) have none of these.
          folded: !!t.folded,
          startedAt: t.startedAt || null,
          endedAt: t.endedAt || null,
          isActive: !!t.isActive,
          minutesBilled: t.minutesBilled || null,
        })));
      }

      // Withdrawal request status history
      try {
        const res = await Instance.get('/vendor/wallet/withdrawals', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.data?.success) setWithdrawals(res.data.data || []);
      } catch (e) {
        console.warn('Withdrawal history fetch error', e);
      }
    } catch (e) {
      console.warn('Wallet fetch error', e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchWallet();
    }, [])
  );

  const onRefresh = () => {
    setRefreshing(true);
    fetchWallet();
  };

  const openWithdrawModal = () => {
    if (!hasPayoutDetails) {
      Alert.alert(
        t('report.payoutTitle'),
        t('report.payoutBody'),
        [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('report.goEditProfile'), onPress: () => navigation.navigate('EditProfile') },
        ]
      );
      return;
    }
    setAmount('');
    setModalVisible(true);
  };

  const submitWithdrawal = async () => {
    const value = Number(amount);
    if (!value || value <= 0) {
      Alert.alert(t('wallet.invalidAmount'));
      return;
    }
    // Checked before the balance test, matching the backend's order: someone with
    // ₹500 asking for ₹500 is stopped by the policy, not by their balance, and
    // "exceeds your balance" would point them at the wrong problem.
    //
    // The backend enforces this same minimum (POST /vendor/wallet/withdraw) — this
    // is only so the astrologer gets the explanation instantly instead of after a
    // round trip. If the policy ever changes server-side, the server's own refusal
    // message is what the catch below shows, so a stale bundle still reads right.
    if (value < MIN_WITHDRAWAL_AMOUNT) {
      showStatusPopup({
        variant: 'info',
        title: t('wallet.minWithdrawTitle'),
        message: t('wallet.minWithdrawBody', { amount: MIN_WITHDRAWAL_AMOUNT }),
      });
      return;
    }
    if (value > (balance ?? 0)) {
      Alert.alert(t('wallet.exceedsBalance'));
      return;
    }
    // Nothing is requested here any more. The amount goes to a review screen that
    // shows the TDS deduction and what will actually arrive, and THAT screen is
    // what calls the API — so no money moves until the astrologer has seen the
    // net figure and confirmed it.
    setModalVisible(false);
    navigation.navigate('WithdrawReview', { amount: value });
  };

  const renderWithdrawal = ({ item: w }) => (
    <View style={styles.withdrawalCard}>
      <View style={styles.withdrawalRow}>
        <Text style={styles.withdrawalAmount}>₹{w.amount}</Text>
        <View style={[styles.statusPill, { backgroundColor: STATUS_COLORS[w.status] || '#999' }]}>
          <Text style={styles.statusPillText}>{w.status.toUpperCase()}</Text>
        </View>
      </View>
      {/* Only for rows that actually had tax withheld. Requests made before TDS
          existed have tds_amount 0 and are shown exactly as before, rather than
          being relabelled after the fact. */}
      {Number(w.tds_amount) > 0 ? (
        <Text style={styles.withdrawalBreakdown}>
          {t('wallet.tdsLine', { percent: w.tds_percent || 10, tds: w.tds_amount, net: w.net_amount })}
        </Text>
      ) : null}
      <Text style={styles.transactionDate}>
        {t('wallet.requested')} {new Date(w.requested_at).toLocaleDateString('en-IN')}
      </Text>
      {w.admin_note ? <Text style={styles.withdrawalNote}>{w.admin_note}</Text> : null}
    </View>
  );

  // "12 Aug, 3:04 PM - 3:14 PM · 8 min" for a folded consultation; the plain timestamp
  // for everything else. The astrologer is paid per minute, so the minutes behind the
  // figure are the first thing they check.
  const clock = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
  const sessionLine = (item) => {
    if (!item.folded || !item.startedAt) return item.dateTime;
    const from = clock(item.startedAt);
    const to = item.isActive ? t('wallet.ongoing') : clock(item.endedAt);
    const span = to ? `${from} - ${to}` : from;
    const mins = item.minutesBilled ? ` · ${t('wallet.minutesBilled', { count: item.minutesBilled })}` : '';
    return `${item.dateTime.split(',')[0]}, ${span}${mins}`;
  };

  const renderTransaction = ({ item }) => {
    const typeIcon = CALL_TYPE_ICONS[item.callType] || null;
    // A real session earning reads "Chat with Ansh Sharma" instead of the generic
    // "Automated chat earning". Gifts have a customerName but no callType/typeIcon (a gift
    // isn't a call/chat/video session) — this used to require BOTH, so a gift's sender name
    // was silently dropped even once the backend started resolving it; falls back to the
    // raw description only when there's truly no customer to attribute it to (withdrawals,
    // refunds, admin corrections).
    const title = item.customerName
      ? (typeIcon
        ? t('report.rowWith', { type: t(typeIcon.labelKey), name: item.customerName })
        : t('report.rowFrom', { what: item.description, name: item.customerName }))
      : item.description;
    const icon = typeIcon || (item.isCredit
      ? { name: 'add-circle', color: '#2E7D32' }
      : { name: 'remove-circle', color: '#D32F2F' });

    return (
      <View style={[styles.transactionCard, { borderLeftColor: icon.color }]}>
        <View style={[styles.transactionIconBadge, { backgroundColor: icon.color + '18' }]}>
          <Ionicons name={icon.name} size={18} color={icon.color} />
        </View>
        <View style={styles.transactionTextCol}>
          <Text style={styles.transactionDescription} numberOfLines={1}>{title}</Text>
          <Text style={styles.transactionDate}>{sessionLine(item)}</Text>
        </View>
        <Text style={[styles.transactionAmount, { color: item.isCredit ? '#2E7D32' : '#D32F2F' }]}>
          {item.isCredit ? `+₹${item.amount}` : `-₹${item.amount}`}
        </Text>
      </View>
    );
  };

  if (loading) {
    return (
      <View style={styles.containerCenter}>
        <ActivityIndicator size="large" color={COLORS.AstroMaroon} />
      </View>
    );
  }

  const activeList = activeTab === 'transactions' ? transactions : withdrawals;

  return (
    <View style={styles.container}>
      <FlatList
        data={activeList}
        keyExtractor={(item) => item.id}
        renderItem={activeTab === 'transactions' ? renderTransaction : renderWithdrawal}
        contentContainerStyle={styles.transactionList}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[COLORS.AstroMaroon]} />
        }
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {activeTab === 'transactions' ? t('wallet.noTransactions') : t('wallet.noWithdrawals')}
          </Text>
        }
        ListHeaderComponent={
          <>
            {/* Wallet Balance Section */}
            <View style={styles.walletCard}>
              <Text style={styles.walletText}>{t('wallet.walletBalance')}</Text>
              <Text style={styles.walletBalance}>₹{balance}</Text>
              <TouchableOpacity style={styles.topUpButton} onPress={openWithdrawModal}>
                <Text style={styles.topUpButtonText}>{t('wallet.requestWithdrawal')}</Text>
              </TouchableOpacity>
            </View>

            {/* Each list gets its own tab instead of stacking in one column, so a long
                withdrawal history can never bury Recent Transactions (or vice versa). */}
            <View style={styles.tabBar}>
              <TouchableOpacity
                style={[styles.tabItem, activeTab === 'transactions' && styles.tabItemActive]}
                onPress={() => setActiveTab('transactions')}
                activeOpacity={0.75}>
                <Text style={[styles.tabLabel, activeTab === 'transactions' && styles.tabLabelActive]}>
                  {t('wallet.transactions')}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.tabItem, activeTab === 'withdrawals' && styles.tabItemActive]}
                onPress={() => setActiveTab('withdrawals')}
                activeOpacity={0.75}>
                <Text style={[styles.tabLabel, activeTab === 'withdrawals' && styles.tabLabelActive]}>
                  {t('wallet.withdrawals')}{withdrawals.length ? ` (${withdrawals.length})` : ''}
                </Text>
              </TouchableOpacity>
            </View>
          </>
        }
      />

      <Modal transparent visible={modalVisible} animationType="fade" onRequestClose={() => setModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>{t('wallet.requestWithdrawal')}</Text>
            <Text style={styles.modalSubtitle}>{t('wallet.walletBalance')}: ₹{balance}</Text>
            {/* States the policy up front, so the popup on submit is a reminder
                rather than the first they hear of it. */}
            <Text style={styles.modalMinNotice}>
              {t('wallet.minWithdrawNotice', { amount: MIN_WITHDRAWAL_AMOUNT })}
            </Text>
            <TextInput
              style={styles.modalInput}
              placeholder={t('wallet.enterAmount')}
              // Also unset before: the placeholder inherited the same DayNight
              // default as the value did.
              placeholderTextColor={COLORS.lightGrey}
              keyboardType="numeric"
              value={amount}
              onChangeText={setAmount}
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity style={styles.modalCancelButton} onPress={() => setModalVisible(false)}>
                <Text style={styles.modalCancelText}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              {/* No spinner: this only validates and opens the review screen now —
                  the request itself is sent from there. */}
              <TouchableOpacity style={styles.modalSubmitButton} onPress={submitWithdrawal}>
                <Text style={styles.modalSubmitText}>{t('wallet.continue')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F5F5F5', padding: 16 },
  containerCenter: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  walletCard: {
    backgroundColor: '#4CAF50',
    borderRadius: 10,
    padding: 20,
    alignItems: 'center',
    marginBottom: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 4,
  },
  walletText: { fontSize: 16, color: '#FFF', marginBottom: 8 },
  walletBalance: { fontSize: 36, fontWeight: 'bold', color: '#FFF', marginBottom: 16 },
  topUpButton: { backgroundColor: '#FFF', paddingVertical: 10, paddingHorizontal: 20, borderRadius: 5 },
  topUpButtonText: { fontSize: 16, color: '#4CAF50', fontWeight: '600' },
  sectionTitle: { fontSize: 18, fontWeight: 'bold', color: '#333', marginBottom: 10 },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#fff',
    borderRadius: 10,
    marginBottom: 14,
    padding: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 1,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 8,
  },
  tabItemActive: {
    backgroundColor: COLORS.AstroMaroon,
  },
  tabLabel: { fontSize: 13, fontWeight: '600', color: '#888' },
  tabLabelActive: { color: '#fff' },
  emptyText: { textAlign: 'center', color: '#999', fontSize: 14, marginTop: 30 },
  transactionList: { paddingBottom: 20 },
  transactionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFF',
    borderRadius: 10,
    borderLeftWidth: 4,
    padding: 14,
    marginBottom: 10,
    gap: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  transactionIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  transactionTextCol: { flex: 1 },
  transactionDescription: { fontSize: 15, fontWeight: '700', color: '#1a1a1a' },
  transactionAmount: { fontSize: 16, fontWeight: 'bold' },
  transactionDate: { fontSize: 12, color: '#888', marginTop: 2 },
  withdrawalCard: {
    backgroundColor: '#FFF',
    borderRadius: 8,
    padding: 16,
    marginBottom: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  withdrawalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  withdrawalAmount: { fontSize: 18, fontWeight: 'bold', color: '#333' },
  statusPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  statusPillText: { fontSize: 11, fontWeight: 'bold', color: '#FFF' },
  withdrawalNote: { fontSize: 13, color: '#D32F2F', marginTop: 6, fontStyle: 'italic' },
  withdrawalBreakdown: { fontSize: 12.5, color: '#6B5C55', marginBottom: 2 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalCard: {
    width: '85%',
    backgroundColor: '#FFF',
    borderRadius: 10,
    padding: 20,
  },
  modalTitle: { fontSize: 18, fontWeight: 'bold', color: '#333', marginBottom: 4 },
  modalSubtitle: { fontSize: 14, color: '#777', marginBottom: 8 },
  modalMinNotice: { fontSize: 13, color: COLORS.AstroMaroon, fontWeight: '600', marginBottom: 14 },
  modalInput: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    marginBottom: 20,
    // An explicit colour is REQUIRED, not cosmetic. With none, the text falls back
    // to the native theme's default, and this app's theme is Theme.AppCompat.DayNight
    // (android/app/src/main/res/values/styles.xml) — so on a device in system dark
    // mode the typed amount rendered white on this white modal and was invisible.
    // Same trap as Registration.js's gender dropdown.
    color: COLORS.black,
    backgroundColor: '#fff',
  },
  modalButtons: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap' },
  modalCancelButton: { paddingVertical: 10, paddingHorizontal: 16, marginRight: 8 },
  modalCancelText: { color: '#777', fontSize: 15, textAlign: 'center' },
  modalSubmitButton: {
    backgroundColor: COLORS.AstroMaroon,
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 8,
    minWidth: 80,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalSubmitText: { color: '#FFF', fontSize: 15, fontWeight: '600', textAlign: 'center' },
});
