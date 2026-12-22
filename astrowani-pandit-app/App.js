// Pandit Partner: the app pandits use to take puja bookings.
//
// Which screens exist depends on where the pandit is:
//   signed out            -> sign in
//   signed in, no profile -> registration
//   pending / rejected / on hold -> the status screen (and editing the profile)
//   approved              -> tabs: Pujas, Profile
// Accepting a puja is a sheet (a task with a start and an end), as iOS presents tasks.

import React from 'react';
import { Pressable, Text, View, useColorScheme } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SessionProvider, useSession } from './src/session';
import { color, space, type } from './src/theme';
import { Button } from './src/ui';
import Icon from './src/Icon';
import SignInScreen from './src/screens/SignInScreen';
import ProfileFormScreen from './src/screens/ProfileFormScreen';
import StatusScreen from './src/screens/StatusScreen';
import BookingsScreen from './src/screens/BookingsScreen';
import BookingScreen from './src/screens/BookingScreen';
import AcceptScreen from './src/screens/AcceptScreen';
import SettingsScreen from './src/screens/SettingsScreen';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();
const PujasStack = createNativeStackNavigator();
const ProfileStack = createNativeStackNavigator();

const large = { headerLargeTitle: true, headerShadowVisible: false, headerStyle: { backgroundColor: color.bg } };

function PujasTab() {
  return (
    <PujasStack.Navigator>
      <PujasStack.Screen name="BookingsList" component={BookingsScreen} options={{ title: 'Pujas', ...large }} />
    </PujasStack.Navigator>
  );
}
function ProfileTab() {
  return (
    <ProfileStack.Navigator>
      <ProfileStack.Screen name="SettingsHome" component={SettingsScreen} options={{ title: 'Profile', ...large }} />
    </ProfileStack.Navigator>
  );
}

function Tabs() {
  return (
    <Tab.Navigator screenOptions={{ headerShown: false, tabBarActiveTintColor: color.accent }}>
      <Tab.Screen name="Pujas" component={PujasTab} options={{ tabBarIcon: ({ color: c }) => <Icon name="list.bullet.rectangle" size={24} tint={c} /> }} />
      <Tab.Screen name="Profile" component={ProfileTab} options={{ tabBarIcon: ({ color: c }) => <Icon name="person.crop.circle" size={24} tint={c} /> }} />
    </Tab.Navigator>
  );
}

function Close({ onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Close" hitSlop={10}>
      <Text style={{ color: color.accent, fontSize: 17 }}>Close</Text>
    </Pressable>
  );
}

function Root() {
  const session = useSession();
  const scheme = useColorScheme();
  if (session.loading) return null; // the native splash stays up

  let screens;
  if (!session.signedIn) {
    screens = <Stack.Screen name="SignIn" component={SignInScreen} options={{ headerShown: false }} />;
  } else if (!session.me) {
    // Signed in, but the account could not be read (offline, or the server not open yet).
    screens = <Stack.Screen name="Offline" component={OfflineScreen} options={{ headerShown: false }} />;
  } else if (!session.pandit) {
    screens = <Stack.Screen name="Register" component={ProfileFormScreen} options={{ title: 'Join as a pandit', ...large }} />;
  } else if (session.pandit.status !== 'approved') {
    screens = (
      <>
        <Stack.Screen name="Status" component={StatusScreen} options={{ title: 'Your account', ...large }} />
        <Stack.Screen name="EditProfile" component={ProfileFormScreen} options={{ title: 'Edit profile' }} />
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings' }} />
      </>
    );
  } else {
    screens = (
      <>
        <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
        <Stack.Screen name="Booking" component={BookingScreen} options={{ title: 'Puja' }} />
        <Stack.Screen name="EditProfile" component={ProfileFormScreen} options={{ title: 'Edit profile' }} />
        <Stack.Screen name="Accept" component={AcceptScreen} options={({ navigation }) => ({
          title: 'Accept puja', presentation: 'modal', headerRight: () => <Close onPress={() => navigation.goBack()} />,
        })} />
      </>
    );
  }

  return (
    <NavigationContainer theme={scheme === 'dark' ? DarkTheme : DefaultTheme}>
      <StatusBar style="auto" />
      <Stack.Navigator screenOptions={{ headerBackButtonDisplayMode: 'minimal' }}>{screens}</Stack.Navigator>
    </NavigationContainer>
  );
}

function OfflineScreen() {
  const session = useSession();
  return (
    <View style={{ flex: 1, backgroundColor: color.bg, alignItems: 'center', justifyContent: 'center', padding: space.xl, gap: space.l }}>
      <Text style={[type.title2, { color: color.text, textAlign: 'center' }]}>Could not reach the server</Text>
      <Text style={[type.callout, { color: color.text2, textAlign: 'center' }]}>{session.meError || 'Please check your internet and try again.'}</Text>
      <Button title="Try again" onPress={() => session.refresh()} style={{ alignSelf: 'stretch' }} />
      <Button title="Sign out" kind="tinted" onPress={() => session.signOut()} style={{ alignSelf: 'stretch' }} />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <SessionProvider>
        <Root />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
