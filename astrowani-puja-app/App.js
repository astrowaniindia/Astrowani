// Book a Pandit: the customer app.
//
// Navigation follows iOS conventions: a tab bar for the three top-level places,
// native stack headers with large titles, and booking / sign-in as sheets that
// slide up (they are tasks with a start and an end, which iOS presents modally).

import React from 'react';
import { Pressable, Text, useColorScheme } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { DarkTheme, DefaultTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SessionProvider, useSession } from './src/session';
import { color } from './src/theme';
import Icon from './src/Icon';
import HomeScreen from './src/screens/HomeScreen';
import PujaScreen from './src/screens/PujaScreen';
import BookScreen from './src/screens/BookScreen';
import MyPujasScreen from './src/screens/MyPujasScreen';
import BookingScreen from './src/screens/BookingScreen';
import AccountScreen from './src/screens/AccountScreen';
import SignInScreen from './src/screens/SignInScreen';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

const largeTitle = {
  headerLargeTitle: true,
  headerLargeTitleShadowVisible: false,
  headerTransparent: false,
  headerStyle: { backgroundColor: color.bg },
  headerShadowVisible: false,
};

function TabStack({ name, component, title }) {
  const S = createNativeStackNavigator();
  return function Inner() {
    return (
      <S.Navigator>
        <S.Screen name={name} component={component} options={{ title, ...largeTitle }} />
      </S.Navigator>
    );
  };
}

const PujasTab = TabStack({ name: 'PujasList', component: HomeScreen, title: 'Book a Pandit' });
const MyPujasTab = TabStack({ name: 'MyPujasList', component: MyPujasScreen, title: 'My Pujas' });
const AccountTab = TabStack({ name: 'AccountHome', component: AccountScreen, title: 'Account' });

function Tabs() {
  return (
    <Tab.Navigator screenOptions={{ headerShown: false, tabBarActiveTintColor: color.accent }}>
      <Tab.Screen name="Pujas" component={PujasTab}
        options={{ tabBarIcon: ({ color: c }) => <Icon name="flame" size={24} tint={c} /> }} />
      <Tab.Screen name="MyPujas" component={MyPujasTab}
        options={{ title: 'My Pujas', tabBarIcon: ({ color: c }) => <Icon name="calendar" size={24} tint={c} /> }} />
      <Tab.Screen name="Account" component={AccountTab}
        options={{ tabBarIcon: ({ color: c }) => <Icon name="person.crop.circle" size={24} tint={c} /> }} />
    </Tab.Navigator>
  );
}

function Root() {
  const session = useSession();
  const scheme = useColorScheme();
  if (session.loading) return null; // the native splash screen stays up meanwhile
  return (
    <NavigationContainer theme={scheme === 'dark' ? DarkTheme : DefaultTheme}>
      <StatusBar style="auto" />
      <Stack.Navigator screenOptions={{ headerBackButtonDisplayMode: 'minimal' }}>
        <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
        <Stack.Screen name="Puja" component={PujaScreen} options={({ route }) => ({ title: route.params.title, headerLargeTitle: true, headerStyle: { backgroundColor: color.bg }, headerShadowVisible: false })} />
        <Stack.Screen name="Booking" component={BookingScreen} options={{ title: 'Booking' }} />
        <Stack.Group screenOptions={{ presentation: 'modal', gestureEnabled: true }}>
          <Stack.Screen name="Book" component={BookScreen} options={({ navigation }) => ({
            title: 'Book a Pandit',
            headerRight: () => <CloseButton onPress={() => navigation.goBack()} />,
          })} />
          <Stack.Screen name="SignIn" component={SignInScreen} options={({ navigation }) => ({
            title: 'Sign in',
            headerRight: () => <CloseButton onPress={() => navigation.goBack()} />,
          })} />
        </Stack.Group>
      </Stack.Navigator>
    </NavigationContainer>
  );
}

function CloseButton({ onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel="Close" hitSlop={10}>
      <Text style={{ color: color.accent, fontSize: 17 }}>Close</Text>
    </Pressable>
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
