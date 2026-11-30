import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  useFonts,
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { NotificationProvider } from '../context/NotificationContext';
import { PaliTrentoLogoSplash } from '../components/PaliTrentoLogoSplash';
import { NotificationToast } from '../components/NotificationToast';
import { isSupabaseConfigured } from '../lib/supabase';
import { COLORS, FONTS } from '../lib/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

let logoSplashPlayed = false;

function RootNavigator({ fontsReady }: { fontsReady: boolean }) {
  const { session, profile, profileLoaded, loading, onboarded, restriction, needsRoleChoice } = useAuth();
  const segments = useSegments();
  const router = useRouter();
  const [splashDone, setSplashDone] = useState(logoSplashPlayed);

  useEffect(() => {
    if (logoSplashPlayed && fontsReady) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsReady]);

  useEffect(() => {
    if (loading || !fontsReady) return;
    const first = segments[0] as string | undefined;
    const second = segments[1] as string | undefined;
    const inOnboarding = first === 'onboarding' || first === 'permissions';
    const inAuth = first === '(auth)';
    const onTerms = first === 'terms';
    const onStatus = first === 'auth-status';
    const onRoleChoice = first === 'choose-role';
    const onAuthCallback = first === 'auth-callback' || first === 'auth';
    const onAdminRoute = first === 'admin' || (first === '(tabs)' && second === 'admin');
    const onSellerRoute = first === 'seller' || (first === '(tabs)' && second === 'store');

    if (onTerms) return; // readable from anywhere

    if (!onboarded) {
      if (!inOnboarding && !onAuthCallback) router.replace('/onboarding');
      return;
    }

    // Suspended / banned accounts are automatically logged out and shown the status screen
    if (restriction) {
      if (!onStatus) router.replace('/auth-status');
      return;
    }

    if (!session) {
      if (!inAuth && !onStatus && !onAuthCallback) router.replace('/(auth)/login');
      return;
    }

    // Wait for profile & ban checks to complete before making authenticated role/route decisions
    if (!profileLoaded) return;

    if (onStatus) {
      router.replace('/(tabs)');
      return;
    }

    // New Google accounts must choose Customer or Business owner first
    if (needsRoleChoice) {
      if (!onRoleChoice) router.replace('/choose-role');
      return;
    }

    // Centralized role-based route protection
    if (onAdminRoute && profile?.role !== 'admin') {
      router.replace('/(tabs)');
      return;
    }
    if (onSellerRoute && profile?.role !== 'business_owner') {
      router.replace('/(tabs)');
      return;
    }

    // Allow choose-role screen to direct newly-registered business owners to /seller/store-setup without racing
    if (onRoleChoice) {
      if (profile?.role !== 'business_owner') router.replace('/(tabs)');
      return;
    }

    if (inOnboarding || (inAuth && second !== 'verify') || onAuthCallback) {
      router.replace('/(tabs)');
    }
  }, [fontsReady, loading, needsRoleChoice, onboarded, profile?.role, profileLoaded, restriction, router, segments, session]);

  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: COLORS.bg },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="onboarding" options={{ animation: 'fade' }} />
        <Stack.Screen name="permissions" />
        <Stack.Screen name="(auth)" options={{ animation: 'fade' }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
        <Stack.Screen name="profile" options={{ animation: 'none' }} />
        <Stack.Screen name="store/[trn]" />
        <Stack.Screen name="product/[id]" />
        <Stack.Screen name="chat/[orderId]" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="seller/product-form" />
        <Stack.Screen name="seller/bulk-products" />
        <Stack.Screen name="seller/standee" />
        <Stack.Screen name="seller/store-setup" />
        <Stack.Screen name="admin/store/[id]" />
        <Stack.Screen name="admin/advisory" />
        <Stack.Screen name="admin/accounts" />
        <Stack.Screen name="admin/reports-management" />
        <Stack.Screen name="admin/support" />
        <Stack.Screen name="admin/marketplace" />
        <Stack.Screen name="admin/pickup-cases" />
        <Stack.Screen name="admin/activity" />
        <Stack.Screen name="admin/reports" />
        <Stack.Screen name="admin/verification-docs" />
        <Stack.Screen name="auth-status" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="auth-callback" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="auth/callback" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="choose-role" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="terms" />
        <Stack.Screen name="notifications" />
        <Stack.Screen name="report-business" />
        <Stack.Screen name="report-product" />
        <Stack.Screen name="support" />
      </Stack>
      <NotificationToast />
      {!logoSplashPlayed && !splashDone && (
        <PaliTrentoLogoSplash
          appReady={fontsReady && !loading}
          onFinish={() => {
            logoSplashPlayed = true;
            setSplashDone(true);
          }}
        />
      )}
    </>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    PlusJakartaSans_400Regular,
    PlusJakartaSans_500Medium,
    PlusJakartaSans_600SemiBold,
    PlusJakartaSans_700Bold,
    PlusJakartaSans_800ExtraBold,
  });

  const fontsReady = fontsLoaded || Boolean(fontError);

  if (!isSupabaseConfigured) {
    SplashScreen.hideAsync().catch(() => {});
    return (
      <SafeAreaProvider>
        <View style={configStyles.wrap}>
          <Text style={configStyles.title}>Configuration Required</Text>
          <Text style={configStyles.body}>
            Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY environment variables.
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <AuthProvider>
        <NotificationProvider>
          <RootNavigator fontsReady={fontsReady} />
        </NotificationProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

const configStyles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 10,
  },
  title: { fontSize: 19, fontFamily: FONTS.extrabold, color: COLORS.ink, textAlign: 'center' },
  body: { fontSize: 13.5, fontFamily: FONTS.medium, color: COLORS.muted, textAlign: 'center', lineHeight: 20 },
});
