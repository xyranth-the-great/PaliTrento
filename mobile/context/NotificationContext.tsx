import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter, useSegments } from 'expo-router';
import { useAuth } from './AuthContext';
import { supabase, uniqueChannelName } from '../lib/supabase';
import {
  ensureDefaultMobilePushEnabled,
  fetchAllNotifications,
  getNotificationPreferences,
  getOwnedStoreIds,
  ORDER_STATUS_LABELS,
  pickupDeadlineNotice,
  resolveAdvisoryAction,
} from '../lib/notifications';
import {
  getPushPermissionStatus,
  initNativeNotifications,
  presentLocalPushNotification,
  PushRegistrationResult,
  registerDevicePushToken,
  requestPushPermission,
  resolveNotificationTapRoute,
  saveDevicePushToken,
  syncAppBadgeCount,
} from '../lib/push';
import type { Tone } from '../components/ui';

export interface InAppToast {
  id: string;
  tag: string;
  title: string;
  body: string;
  tone: Tone;
  onPress?: () => void;
}

interface NotificationContextValue {
  unreadCount: number;
  setUnreadCountDirect: (count: number) => void;
  refreshUnreadCount: () => Promise<void>;
  activeToast: InAppToast | null;
  showToast: (toast: Omit<InAppToast, 'id'>) => void;
  dismissToast: () => void;
  setActiveChatOrderId: (orderId: string | null) => void;
  pushState: PushRegistrationResult;
  refreshPushRegistration: () => Promise<PushRegistrationResult>;
}

const DEFAULT_PUSH_STATE: PushRegistrationResult = {
  status: Platform.OS === 'web' ? 'web' : 'disabled',
  token: null,
  message: Platform.OS === 'web' ? 'Web preview mode' : 'Checking push status…',
};

const NotificationContext = createContext<NotificationContextValue | null>(null);

export function NotificationProvider({ children }: { children: React.ReactNode }) {
  const { session, profile, profileLoaded, loading, restriction, needsRoleChoice } = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const segmentsRef = useRef<string[]>([]);
  segmentsRef.current = segments as string[];

  const [unreadCount, setUnreadCount] = useState(0);
  const [activeToast, setActiveToast] = useState<InAppToast | null>(null);
  const [pushState, setPushState] = useState<PushRegistrationResult>(DEFAULT_PUSH_STATE);
  const pushRegisteredRef = useRef(false);
  pushRegisteredRef.current = pushState.status === 'registered';
  const activeChatOrderIdRef = useRef<string | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenWarningBucketsRef = useRef<Set<string>>(new Set());

  const setActiveChatOrderId = useCallback((orderId: string | null) => {
    activeChatOrderIdRef.current = orderId;
  }, []);

  const setUnreadCountDirect = useCallback((count: number) => {
    const safe = Math.max(0, Math.floor(count));
    setUnreadCount(safe);
    syncAppBadgeCount(safe);
  }, []);

  const userId = session?.user?.id || null;
  const isBusinessOwner = (profile?.role ?? session?.user?.user_metadata?.role) === 'business_owner';
  const enabled = Boolean(userId && !loading && profileLoaded && !restriction && !needsRoleChoice);

  const dismissToast = useCallback(() => {
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setActiveToast(null);
  }, []);

  const showToast = useCallback((toast: Omit<InAppToast, 'id'>) => {
    if (dismissTimerRef.current) {
      clearTimeout(dismissTimerRef.current);
    }
    setActiveToast({ ...toast, id: `${Date.now()}-${Math.random()}` });
    dismissTimerRef.current = setTimeout(() => {
      setActiveToast(null);
      dismissTimerRef.current = null;
    }, 6500);
  }, []);

  const deliverAccountWarning = useCallback(
    async (params: { id?: string | null; reason: string; actorName?: string | null; body?: string }) => {
      const cleanReason = params.reason.trim();
      const bucket = `${cleanReason.toLowerCase().slice(0, 64)}:${Math.floor(Date.now() / 60_000)}`;
      if (params.id && seenWarningBucketsRef.current.has(`id:${params.id}`)) return;
      if (seenWarningBucketsRef.current.has(bucket)) return;
      if (params.id) seenWarningBucketsRef.current.add(`id:${params.id}`);
      seenWarningBucketsRef.current.add(bucket);

      const title = 'Account Warning';
      const body =
        params.body ||
        (params.actorName ? `Warning from ${params.actorName}: ${cleanReason}` : cleanReason || 'You received an account warning from an administrator.');

      if (userId && params.id) {
        AsyncStorage.setItem(`palitrento_last_seen_warning_id_${userId}`, params.id).catch(() => {});
      }

      showToast({
        tag: 'ACCOUNT WARNING',
        title,
        body,
        tone: 'bad',
        onPress: () => router.push('/(tabs)/account'),
      });

      // Local fallback when remote FCM is not registered on this device (FCM already delivers the OS alert when registered)
      if (!pushRegisteredRef.current) {
        presentLocalPushNotification({
          title,
          body,
          channelId: 'moderation',
          data: { pathname: '/(tabs)/account' },
        });
      }
    },
    [router, showToast, userId]
  );

  const checkUnseenWarnings = useCallback(async () => {
    if (!enabled || !userId) return;
    try {
      const { data } = await supabase
        .from('account_moderation_actions')
        .select('id, reason, created_at')
        .eq('target_user_id', userId)
        .eq('action', 'warn')
        .order('created_at', { ascending: false })
        .limit(1);
      const latest = data?.[0];
      if (!latest?.id) return;

      const storageKey = `palitrento_last_seen_warning_id_${userId}`;
      const lastSeenId = await AsyncStorage.getItem(storageKey);
      if (lastSeenId === latest.id) return;

      // On very first baseline check, record existing old warnings (> 10 min old) without re-alerting
      const ageMs = Date.now() - Date.parse(latest.created_at ?? '');
      if (!lastSeenId && Number.isFinite(ageMs) && ageMs > 10 * 60_000) {
        await AsyncStorage.setItem(storageKey, latest.id);
        return;
      }

      await AsyncStorage.setItem(storageKey, latest.id);
      await deliverAccountWarning({
        id: latest.id,
        reason: latest.reason || 'Please review your account warning.',
      });
    } catch {
      // Non-fatal on offline / transient errors
    }
  }, [deliverAccountWarning, enabled, userId]);

  const refreshUnreadCount = useCallback(async () => {
    if (!enabled || !userId) {
      setUnreadCount(0);
      syncAppBadgeCount(0);
      return;
    }
    try {
      const items = await fetchAllNotifications(userId, isBusinessOwner);
      const count = items.filter((i) => !i.isRead).length;
      setUnreadCount(count);
      syncAppBadgeCount(count);
    } catch {
      // Keep previous unread count if offline/transient error
    }
  }, [enabled, isBusinessOwner, userId]);

  const refreshPushRegistration = useCallback(async (): Promise<PushRegistrationResult> => {
    if (Platform.OS === 'web') {
      const webState: PushRegistrationResult = {
        status: 'web',
        token: null,
        message: 'Web preview mode',
      };
      setPushState(webState);
      return webState;
    }
    if (!enabled || !userId) {
      const idle: PushRegistrationResult = {
        status: 'disabled',
        token: null,
        message: 'Sign in to enable push notifications.',
      };
      setPushState(idle);
      return idle;
    }

    const prefs = await ensureDefaultMobilePushEnabled(userId);
    if (!prefs.push) {
      const off: PushRegistrationResult = {
        status: 'disabled',
        token: null,
        message: 'Push notifications are turned off in Settings.',
      };
      setPushState(off);
      return off;
    }

    // Automatically request Android notification permission once on first signed-in launch
    const permStatus = await getPushPermissionStatus();
    if (permStatus === 'undetermined') {
      const askedKey = 'palitrento_push_perm_asked_v1';
      const alreadyAsked = await AsyncStorage.getItem(askedKey).catch(() => null);
      if (alreadyAsked !== '1') {
        await AsyncStorage.setItem(askedKey, '1').catch(() => {});
        await requestPushPermission();
      }
    }

    const res = await registerDevicePushToken(userId);
    setPushState(res);
    return res;
  }, [enabled, userId]);

  // Initialize Android channels + notification handler once
  useEffect(() => {
    initNativeNotifications();
  }, []);

  // Sync unread count, warning catch-up + FCM device token registration on auth change
  useEffect(() => {
    refreshUnreadCount();
    refreshPushRegistration();
    checkUnseenWarnings();
  }, [checkUnseenWarnings, refreshPushRegistration, refreshUnreadCount]);

  const refreshUnreadCountRef = useRef(refreshUnreadCount);
  refreshUnreadCountRef.current = refreshUnreadCount;

  // Listen for native notification taps (foreground, background, and cold-start)
  useEffect(() => {
    if (Platform.OS === 'web' || !enabled) return;
    let active = true;
    let responseSub: { remove: () => void } | null = null;
    let receivedSub: { remove: () => void } | null = null;
    let tokenSub: { remove: () => void } | null = null;
    let coldStartTimer: ReturnType<typeof setTimeout> | null = null;

    const handleTapData = (data?: Record<string, unknown> | null) => {
      const target = resolveNotificationTapRoute(data);
      router.push(
        target.params
          ? ({ pathname: target.pathname, params: target.params } as any)
          : (target.pathname as any)
      );
    };

    (async () => {
      try {
        const Notifications = await import('expo-notifications');
        if (!active) return;

        // Cold-start tap check — defer briefly so RootNavigator settles onto /(tabs) first
        const last = Notifications.getLastNotificationResponse();
        if (last?.notification?.request?.content?.data) {
          const data = last.notification.request.content.data as Record<string, unknown>;
          Notifications.clearLastNotificationResponse();
          coldStartTimer = setTimeout(() => {
            if (active) handleTapData(data);
          }, 350);
        }

        // Foreground / background tap listener
        responseSub = Notifications.addNotificationResponseReceivedListener((response) => {
          const data = response?.notification?.request?.content?.data as
            | Record<string, unknown>
            | undefined;
          handleTapData(data);
        });

        // Refresh inbox count when remote FCM push arrives while foregrounded
        receivedSub = Notifications.addNotificationReceivedListener(() => {
          refreshUnreadCountRef.current();
        });

        // Sync rotated FCM token automatically when OS refreshes it
        if (userId) {
          tokenSub = Notifications.addPushTokenListener(async (newToken) => {
            if (typeof newToken?.data === 'string' && newToken.data.trim()) {
              const res = await saveDevicePushToken(userId, newToken.data.trim());
              if (active) setPushState(res);
            }
          });
        }
      } catch (e) {
        console.warn('[push] listener setup error:', e);
      }
    })();

    return () => {
      active = false;
      if (coldStartTimer) clearTimeout(coldStartTimer);
      responseSub?.remove();
      receivedSub?.remove();
      tokenSub?.remove();
    };
  }, [enabled, router, userId]);

  // Refresh unread count & catch up any unseen warnings when app returns to foreground (plus lightweight 20s fallback poll while active)
  useEffect(() => {
    if (!enabled) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshUnreadCount();
        checkUnseenWarnings();
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') {
        checkUnseenWarnings();
      }
    }, 20_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [checkUnseenWarnings, enabled, refreshUnreadCount]);

  // Live Supabase Realtime listeners (advisories, order status, reservations, chat messages)
  useEffect(() => {
    if (!enabled || !userId) return;

    let cancelled = false;
    const channels: ReturnType<typeof supabase.channel>[] = [];

    (async () => {
      // 1. Live advisories
      const advisoryCh = supabase
        .channel(uniqueChannelName(`rn-advisory-toast-${userId}`))
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'advisories' },
          async (payload) => {
            if (cancelled) return;
            const adv = payload.new as any;
            if (!adv) return;
            if (adv.recipient_id && adv.recipient_id !== userId) return;
            if (adv.published_at && Date.parse(adv.published_at) > Date.now() + 60_000) return;
            if (adv.expires_at && Date.parse(adv.expires_at) <= Date.now()) return;

            refreshUnreadCount();

            const isAccountWarning =
              adv.recipient_id === userId &&
              (String(adv.title || '').toLowerCase().includes('warning') ||
                String(adv.body || '').toLowerCase().startsWith('warning from'));

            if (isAccountWarning) {
              const reasonText = String(adv.body || adv.title || '').replace(/^Warning from [^:]+:\s*/i, '');
              await deliverAccountWarning({
                reason: reasonText,
                body: adv.body || adv.title || 'You received an account warning.',
              });
              return;
            }

            const prefs = await getNotificationPreferences(userId);
            if (adv.category === 'PRICE_CAP' && !prefs.price_caps) return;
            if (
              (adv.category === 'ANNOUNCEMENT' || adv.category === 'GENERAL') &&
              !prefs.store_announcements
            ) {
              return;
            }

            const catTone: Record<string, Tone> = {
              PRICE_CAP: 'ok',
              ANNOUNCEMENT: 'info',
              EMERGENCY: 'bad',
              GENERAL: 'warn',
            };
            const mapped = resolveAdvisoryAction(adv.action_url);
            const title = adv.title || 'New advisory';
            const body = adv.body || '';

            showToast({
              tag: String(adv.category || 'ADVISORY').replace(/_/g, ' '),
              title,
              body,
              tone: catTone[adv.category] || 'warn',
              onPress: () =>
                mapped
                  ? router.push(
                      mapped.params
                        ? ({ pathname: mapped.pathname, params: mapped.params } as any)
                        : (mapped.pathname as any)
                    )
                  : router.push('/notifications'),
            });

            if (prefs.push && !pushRegisteredRef.current) {
              presentLocalPushNotification({
                title,
                body,
                channelId: 'advisories',
                data: mapped
                  ? { pathname: mapped.pathname, params: mapped.params }
                  : { pathname: '/notifications' },
              });
            }
          }
        )
        .subscribe();
      channels.push(advisoryCh);

      // 1b. Direct account moderation warnings (works even if advisories realtime is filtered)
      const modWarnCh = supabase
        .channel(uniqueChannelName(`rn-mod-warn-${userId}`))
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'account_moderation_actions',
            filter: `target_user_id=eq.${userId}`,
          },
          async (payload) => {
            if (cancelled) return;
            const row = payload.new as any;
            if (!row || row.action !== 'warn') return;
            refreshUnreadCount();
            await deliverAccountWarning({
              id: row.id,
              reason: row.reason || 'Please review your account warning.',
            });
          }
        )
        .subscribe();
      channels.push(modWarnCh);

      // 2. Order status changes — listen to INSERT on order_status_notifications (only fires on genuine status transitions, avoiding REPLICA IDENTITY FULL duplicate alerts)
      const orderStatusCh = supabase
        .channel(uniqueChannelName(`rn-order-toast-${userId}`))
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'order_status_notifications',
            filter: `buyer_id=eq.${userId}`,
          },
          async (payload) => {
            if (cancelled) return;
            const row = payload.new as any;
            const notifying = ['CONFIRMED', 'READY_FOR_PICKUP', 'COMPLETED', 'CANCELLED', 'EXPIRED'];
            if (!row || !notifying.includes(row.new_status)) {
              return;
            }

            refreshUnreadCount();

            const prefs = await getNotificationPreferences(userId);
            const mandatory = ['READY_FOR_PICKUP', 'EXPIRED'].includes(row.new_status);
            if (!prefs.orders && !mandatory) return;

            // Fetch order details for deadline/cancellation reason
            const { data: order } = await supabase
              .from('orders')
              .select('id, status, ready_at, cancellation_reason, cancellation_actor')
              .eq('id', row.order_id)
              .maybeSingle();
            if (cancelled) return;

            const statusLabel = ORDER_STATUS_LABELS[row.new_status] || row.new_status;
            const statusMessages: Record<string, string> = {
              CONFIRMED: 'Your order has been confirmed!',
              READY_FOR_PICKUP: `Ready for pickup. ${pickupDeadlineNotice(order?.ready_at)}`,
              COMPLETED: 'Your order has been completed!',
              CANCELLED:
                order?.cancellation_actor === 'CUSTOMER'
                  ? 'You cancelled this reservation.'
                  : order?.cancellation_actor === 'BUSINESS_OWNER'
                  ? `Store cancelled your reservation.${order?.cancellation_reason ? ` Reason: ${order.cancellation_reason}` : ''}`
                  : `Reservation cancelled.${order?.cancellation_reason ? ` Reason: ${order.cancellation_reason}` : ''}`,
              EXPIRED:
                order?.cancellation_reason ||
                'Your reservation expired because it was not picked up within 72 hours.',
            };
            const statusTone: Record<string, Tone> = {
              CONFIRMED: 'ok',
              READY_FOR_PICKUP: 'info',
              COMPLETED: 'ok',
              CANCELLED: 'bad',
              EXPIRED: 'bad',
            };
            const shortId = String(row.order_id || '').slice(0, 8);
            const title = `Order ${statusLabel} (#${shortId})`;
            const body = statusMessages[row.new_status] || `Status updated to ${statusLabel}`;

            showToast({
              tag: `ORDER ${statusLabel.toUpperCase()}`,
              title: `Order #${shortId}`,
              body,
              tone: statusTone[row.new_status] || 'info',
              onPress: () =>
                router.push({ pathname: '/(tabs)/orders', params: { orderId: row.order_id } }),
            });

            if ((prefs.push || mandatory) && !pushRegisteredRef.current) {
              presentLocalPushNotification({
                title,
                body,
                channelId: 'orders',
                data: { pathname: '/(tabs)/orders', params: { orderId: row.order_id } },
              });
            }
          }
        )
        .subscribe();
      channels.push(orderStatusCh);

      // 3. Reservation notifications (business owners)
      if (isBusinessOwner) {
        const storeIds = await getOwnedStoreIds(userId);
        if (!cancelled && storeIds.length > 0) {
          const resCh = supabase
            .channel(uniqueChannelName(`rn-res-notif-${userId}`))
            .on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table: 'reservation_notifications',
                filter: `owner_id=eq.${userId}`,
              },
              async (payload) => {
                if (cancelled) return;
                refreshUnreadCount();
                if (payload.eventType === 'INSERT') {
                  const prefs = await getNotificationPreferences(userId);
                  if (!prefs.orders) return;
                  const row = payload.new as any;
                  const title = 'New customer reservation';
                  const body = `Order #${String(row?.order_id || '').slice(0, 8)} is waiting for confirmation.`;
                  showToast({
                    tag: 'NEW RESERVATION',
                    title,
                    body,
                    tone: 'info',
                    onPress: () => router.push('/(tabs)/store'),
                  });
                  if (prefs.push && !pushRegisteredRef.current) {
                    presentLocalPushNotification({
                      title,
                      body,
                      channelId: 'orders',
                      data: { pathname: '/(tabs)/store' },
                    });
                  }
                }
              }
            )
            .subscribe();
          channels.push(resCh);
        }
      }

      // 4. Unread chat messages on ALL of the user's orders (RLS scopes events strictly to user's orders, so new orders & >100 orders work live)
      if (!cancelled) {
        const msgCh = supabase
          .channel(uniqueChannelName(`rn-msg-notif-${userId}`))
          .on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'messages',
            },
            async (payload) => {
              if (cancelled) return;
              const msg = payload.new as any;
              if (!msg || msg.sender_id === userId) return;
              const prefs = await getNotificationPreferences(userId);
              if (!prefs.messages) return;

              refreshUnreadCount();

              // Only suppress toast if user is currently viewing THIS exact order's chat
              if (
                segmentsRef.current[0] === 'chat' &&
                activeChatOrderIdRef.current === String(msg.order_id)
              ) {
                return;
              }

              const title = `New message • Order #${String(msg.order_id).slice(0, 8)}`;
              const body = msg.content || 'Sent you a message';
              showToast({
                tag: 'NEW MESSAGE',
                title: `Order #${String(msg.order_id).slice(0, 8)}`,
                body,
                tone: 'info',
                onPress: () =>
                  router.push({ pathname: '/chat/[orderId]', params: { orderId: msg.order_id } }),
              });
              if (prefs.push && !pushRegisteredRef.current) {
                presentLocalPushNotification({
                  title,
                  body,
                  channelId: 'messages',
                  data: { pathname: '/chat/[orderId]', params: { orderId: msg.order_id } },
                });
              }
            }
          )
          .subscribe();
        channels.push(msgCh);
      }
    })();

    return () => {
      cancelled = true;
      channels.forEach((ch) => {
        supabase.removeChannel(ch);
      });
    };
  }, [deliverAccountWarning, enabled, isBusinessOwner, refreshUnreadCount, router, showToast, userId]);

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    };
  }, []);

  const contextValue = useMemo<NotificationContextValue>(
    () => ({
      unreadCount,
      setUnreadCountDirect,
      refreshUnreadCount,
      activeToast,
      showToast,
      dismissToast,
      setActiveChatOrderId,
      pushState,
      refreshPushRegistration,
    }),
    [
      unreadCount,
      setUnreadCountDirect,
      refreshUnreadCount,
      activeToast,
      showToast,
      dismissToast,
      setActiveChatOrderId,
      pushState,
      refreshPushRegistration,
    ]
  );

  return (
    <NotificationContext.Provider value={contextValue}>
      {children}
    </NotificationContext.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(NotificationContext);
  if (!ctx) throw new Error('useNotifications must be used inside NotificationProvider');
  return ctx;
}
