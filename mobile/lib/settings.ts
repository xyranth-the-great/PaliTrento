import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import {
  DEFAULT_NOTIFICATION_PREFS,
  MOBILE_PUSH_DEFAULT_APPLIED_PREFIX,
  MOBILE_PUSH_OPTOUT_PREFIX,
  NotificationPreferences,
} from './notifications';

export const NOTIF_STORAGE_KEY = 'palitrento_notifications';
export const PRIVACY_STORAGE_KEY = 'palitrento_privacy';

function notifStorageKey(userId: string): string {
  return `${NOTIF_STORAGE_KEY}_${userId}`;
}

function privacyStorageKey(userId?: string): string {
  return userId ? `${PRIVACY_STORAGE_KEY}_${userId}` : PRIVACY_STORAGE_KEY;
}

function chunkArray<T>(items: T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export interface PrivacyPreferences {
  show_name: boolean;
  show_barangay: boolean;
  store_contact: boolean;
  analytics: boolean;
  lgu_data: boolean;
}

export const DEFAULT_PRIVACY_PREFS: PrivacyPreferences = {
  show_name: true,
  show_barangay: true,
  store_contact: true,
  analytics: true,
  lgu_data: false,
};

// ---------------------------------------------------------------------------
// Notification Preferences (parity with settings.js & notification_preferences)
// ---------------------------------------------------------------------------
export async function loadNotificationPrefs(userId: string): Promise<NotificationPreferences> {
  const key = notifStorageKey(userId);
  try {
    const dbRes = await supabase
      .from('notification_preferences')
      .select('orders, messages, price_caps, store_announcements, push')
      .eq('id', userId)
      .maybeSingle();

    if (!dbRes.error && dbRes.data) {
      const data = dbRes.data;
      const prefs: NotificationPreferences = {
        orders: data.orders ?? true,
        messages: data.messages ?? true,
        price_caps: data.price_caps ?? true,
        store_announcements: data.store_announcements ?? true,
        push: data.push ?? true,
      };
      await AsyncStorage.setItem(key, JSON.stringify(prefs)).catch(() => {});
      return prefs;
    }
  } catch {
    // Fallback to cached local preferences
  }

  try {
    const cached = await AsyncStorage.getItem(key);
    if (cached) {
      const parsed = JSON.parse(cached);
      return {
        orders: parsed.orders ?? true,
        messages: parsed.messages ?? true,
        price_caps: parsed.price_caps ?? true,
        store_announcements: parsed.store_announcements ?? true,
        push: parsed.push ?? true,
      };
    }
  } catch {
    // Ignore storage read errors
  }

  return { ...DEFAULT_NOTIFICATION_PREFS };
}

export async function saveNotificationPrefs(
  userId: string,
  prefs: NotificationPreferences
): Promise<void> {
  const { error } = await supabase
    .from('notification_preferences')
    .upsert(
      {
        id: userId,
        orders: prefs.orders,
        messages: prefs.messages,
        price_caps: prefs.price_caps,
        store_announcements: prefs.store_announcements,
        push: prefs.push,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' }
    );
  if (error) throw new Error(error.message);

  await AsyncStorage.setItem(notifStorageKey(userId), JSON.stringify(prefs)).catch(() => {});
  await AsyncStorage.setItem(`${MOBILE_PUSH_DEFAULT_APPLIED_PREFIX}${userId}`, '1').catch(() => {});
  if (prefs.push) {
    await AsyncStorage.removeItem(`${MOBILE_PUSH_OPTOUT_PREFIX}${userId}`).catch(() => {});
  } else {
    await AsyncStorage.setItem(`${MOBILE_PUSH_OPTOUT_PREFIX}${userId}`, '1').catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Privacy Preferences (per-user device storage)
// ---------------------------------------------------------------------------
export async function loadPrivacyPrefs(userId?: string): Promise<PrivacyPreferences> {
  try {
    const raw = await AsyncStorage.getItem(privacyStorageKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        show_name: parsed.show_name ?? true,
        show_barangay: parsed.show_barangay ?? true,
        store_contact: parsed.store_contact ?? true,
        analytics: parsed.analytics ?? true,
        lgu_data: parsed.lgu_data ?? false,
      };
    }
  } catch {
    // Ignore parse error
  }
  return { ...DEFAULT_PRIVACY_PREFS };
}

export async function savePrivacyPrefs(
  prefs: PrivacyPreferences,
  userId?: string
): Promise<void> {
  await AsyncStorage.setItem(privacyStorageKey(userId), JSON.stringify(prefs));
}

// ---------------------------------------------------------------------------
// Personal Data & Chat History Export (chunked for >100 orders)
// ---------------------------------------------------------------------------
async function getUserOrderIds(userId: string): Promise<string[]> {
  const { data: stores, error: storeErr } = await supabase
    .from('stores')
    .select('id')
    .eq('user_id', userId);
  if (storeErr) throw new Error(storeErr.message);

  const storeIds = (stores || []).map((s: { id: string }) => s.id);
  const query =
    storeIds.length > 0
      ? supabase
          .from('orders')
          .select('id')
          .or(`buyer_id.eq.${userId},store_id.in.(${storeIds.join(',')})`)
      : supabase.from('orders').select('id').eq('buyer_id', userId);

  const { data: orders, error: ordErr } = await query;
  if (ordErr) throw new Error(ordErr.message);
  return (orders || []).map((o: { id: string }) => o.id);
}

async function fetchOrdersByIds(orderIds: string[]) {
  if (orderIds.length === 0) return [];
  const all: any[] = [];
  for (const chunk of chunkArray(orderIds, 100)) {
    const { data, error } = await supabase
      .from('orders')
      .select('id, status, quantity, total_price, payment_method, created_at')
      .in('id', chunk);
    if (error) throw new Error(error.message);
    if (data) all.push(...data);
  }
  all.sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
  return all;
}

async function fetchMessagesByOrderIds(orderIds: string[], ascending: boolean) {
  if (orderIds.length === 0) return [];
  const all: any[] = [];
  for (const chunk of chunkArray(orderIds, 100)) {
    const { data, error } = await supabase
      .from('messages')
      .select('id, order_id, sender_id, content, created_at')
      .in('order_id', chunk);
    if (error) throw new Error(error.message);
    if (data) all.push(...data);
  }
  all.sort((a, b) => {
    const diff = new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime();
    return ascending ? diff : -diff;
  });
  return all;
}

export async function buildPersonalDataExport(
  userId: string,
  email?: string | null
): Promise<{ text: string; ordersCount: number; messagesCount: number }> {
  const orderIds = await getUserOrderIds(userId);

  const [profileRes, orders, allMessages] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
    fetchOrdersByIds(orderIds),
    fetchMessagesByOrderIds(orderIds, false),
  ]);

  if (profileRes.error) throw new Error(profileRes.error.message);

  const profile = profileRes.data || {};
  const messages = allMessages.slice(0, 200);

  const lines: string[] = [
    'PALITRENTO — PERSONAL DATA EXPORT',
    `Exported at: ${new Date().toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}`,
    '',
    'PROFILE',
    `Name: ${profile.full_name || '—'}`,
    `Email: ${email || profile.email || '—'}`,
    `Role: ${profile.role || 'customer'}`,
    `Barangay: ${profile.barangay || '—'}`,
    `User ID: ${userId}`,
    '',
    `ORDERS (${orders.length})`,
  ];

  if (orders.length === 0) {
    lines.push('No orders recorded.');
  } else {
    orders.slice(0, 50).forEach((o: any, i: number) => {
      const price = Number(o.total_price || 0).toLocaleString('en-PH', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      const date = o.created_at
        ? new Date(o.created_at).toLocaleDateString('en-PH', { dateStyle: 'medium' })
        : '—';
      lines.push(
        `${i + 1}. #${String(o.id).slice(0, 8)} • ${o.status} • Qty ${o.quantity ?? 1} • ₱${price} • ${o.payment_method || 'CASH'} • ${date}`
      );
    });
    if (orders.length > 50) lines.push(`...and ${orders.length - 50} earlier orders.`);
  }

  lines.push('', `CHAT MESSAGES (${allMessages.length})`);
  if (messages.length === 0) {
    lines.push('No messages recorded.');
  } else {
    messages.slice(0, 50).forEach((m: any) => {
      const who = m.sender_id === userId ? 'You' : 'Other party';
      const ts = m.created_at
        ? new Date(m.created_at).toLocaleString('en-PH', { dateStyle: 'short', timeStyle: 'short' })
        : '';
      lines.push(`[${ts}] (#${String(m.order_id).slice(0, 8)}) ${who}: ${m.content || ''}`);
    });
    if (allMessages.length > 50) lines.push(`...and ${allMessages.length - 50} older messages.`);
  }

  return {
    text: lines.join('\n'),
    ordersCount: orders.length,
    messagesCount: allMessages.length,
  };
}

export async function buildChatHistoryExport(
  userId: string,
  email?: string | null
): Promise<{ text: string; messagesCount: number }> {
  const orderIds = await getUserOrderIds(userId);
  if (orderIds.length === 0) {
    return { text: '', messagesCount: 0 };
  }

  const rows = await fetchMessagesByOrderIds(orderIds, true);
  if (rows.length === 0) return { text: '', messagesCount: 0 };

  const lines: string[] = [
    'PALITRENTO — CHAT HISTORY EXPORT',
    `User: ${email || userId}`,
    `Exported at: ${new Date().toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}`,
    `Total messages: ${rows.length}`,
    '',
  ];

  rows.forEach((m: any) => {
    const who = m.sender_id === userId ? 'You' : 'Counterparty';
    const ts = m.created_at
      ? new Date(m.created_at).toLocaleString('en-PH', { dateStyle: 'short', timeStyle: 'short' })
      : '';
    lines.push(`[${ts}] Order #${String(m.order_id).slice(0, 8)} • ${who}: ${m.content || ''}`);
  });

  return { text: lines.join('\n'), messagesCount: rows.length };
}

// ---------------------------------------------------------------------------
// Recursive Storage Cleanup Helper
// ---------------------------------------------------------------------------
async function removeStorageFolderRecursive(bucket: string, prefix: string): Promise<void> {
  try {
    const { data: entries } = await supabase.storage.from(bucket).list(prefix, { limit: 200 });
    if (!entries || entries.length === 0) return;

    const filesToDelete: string[] = [];
    for (const entry of entries) {
      const fullPath = `${prefix}/${entry.name}`;
      // Supabase storage returns folders with id === null and metadata === null
      if (entry.id === null && !entry.metadata) {
        await removeStorageFolderRecursive(bucket, fullPath);
      } else {
        filesToDelete.push(fullPath);
      }
    }

    if (filesToDelete.length > 0) {
      for (const batch of chunkArray(filesToDelete, 100)) {
        await supabase.storage.from(bucket).remove(batch);
      }
    }
  } catch {
    // Non-fatal post-delete storage cleanup
  }
}

// ---------------------------------------------------------------------------
// Danger Zone: Delete Account & Delete Store
// ---------------------------------------------------------------------------
export async function deleteMyAccount(onBeforeSignOut?: () => void): Promise<void> {
  const { data, error } = await supabase.functions.invoke('delete-account', {
    body: { confirmation: 'DELETE' },
  });

  if (error) {
    let message = error.message || 'Account deletion failed.';
    const ctx = (error as any)?.context;
    if (ctx && typeof ctx.clone === 'function') {
      try {
        const body = await ctx.clone().json();
        if (typeof body?.error === 'string' && body.error) message = body.error;
      } catch {
        // Ignore parse error
      }
    }
    throw new Error(message);
  }

  if (data?.success !== true) {
    throw new Error(data?.error || 'Account deletion failed.');
  }

  // Clear local PaliTrento AsyncStorage keys before signing out
  try {
    const allKeys = await AsyncStorage.getAllKeys();
    const appKeys = allKeys.filter((k) => k.startsWith('palitrento_'));
    if (appKeys.length > 0) {
      await AsyncStorage.multiRemove(appKeys);
    }
  } catch {
    // Non-fatal
  }

  onBeforeSignOut?.();
  await supabase.auth.signOut({ scope: 'local' });
}

export async function deleteMyStore(userId: string): Promise<void> {
  const { data: stores, error: findErr } = await supabase
    .from('stores')
    .select('id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1);
  if (findErr) throw new Error(findErr.message);
  if (!stores || stores.length === 0) {
    throw new Error('No store found for your account.');
  }

  const storeId = stores[0].id;

  // Prevent deleting a store while buyers still have active reservations
  const { data: activeOrders, error: orderCheckErr } = await supabase
    .from('orders')
    .select('id')
    .eq('store_id', storeId)
    .in('status', ['PENDING', 'CONFIRMED', 'READY'])
    .limit(1);
  if (orderCheckErr) throw new Error(orderCheckErr.message);
  if (activeOrders && activeOrders.length > 0) {
    throw new Error(
      'You still have active orders (Pending, Confirmed, or Ready for Pickup). Complete or cancel them before deleting your store.'
    );
  }

  // Delete database records first so storage assets are never orphaned if DB fails
  const { error: prodDelErr } = await supabase.from('products').delete().eq('store_id', storeId);
  if (prodDelErr) throw new Error(prodDelErr.message);

  const { error: storeDelErr } = await supabase.from('stores').delete().eq('id', storeId);
  if (storeDelErr) throw new Error(storeDelErr.message);

  // Revert role to customer if no other stores exist
  const { data: remaining, error: remErr } = await supabase
    .from('stores')
    .select('id')
    .eq('user_id', userId);
  if (!remErr && (!remaining || remaining.length === 0)) {
    const { error: roleErr } = await supabase
      .from('profiles')
      .update({ role: 'customer' })
      .eq('id', userId);
    if (roleErr) throw new Error(`Store deleted, but could not update account role: ${roleErr.message}`);
  }

  // Best-effort recursive storage cleanup AFTER DB delete succeeds
  await Promise.all([
    removeStorageFolderRecursive('store-images', userId),
    removeStorageFolderRecursive('product-images', userId),
  ]);
}
