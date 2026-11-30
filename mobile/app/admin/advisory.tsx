import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { appAlert } from '../../lib/alert';
import { useRequireRole } from '../../lib/guards';
import { ADVISORY_CATEGORIES, ADVISORY_PRIORITIES, BARANGAYS } from '../../lib/constants';
import { adminGetAdvisories, adminSendAdvisory } from '../../lib/seller';
import { Button, Card, ChipGroup, Field, ScreenHeader, SectionLabel, StatusPill } from '../../components/ui';
import { COLORS, FONTS } from '../../lib/theme';

const PRIORITY_TONE: Record<string, 'muted' | 'info' | 'warn' | 'bad'> = {
  low: 'muted',
  normal: 'info',
  high: 'warn',
  critical: 'bad',
};

export default function AdvisoryScreen() {
  const insets = useSafeAreaInsets();
  const { allowed, checking } = useRequireRole('admin');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [category, setCategory] = useState('PRICE_CAP');
  const [priority, setPriority] = useState('normal');
  const [barangay, setBarangay] = useState('');
  const [days, setDays] = useState('');
  const [sending, setSending] = useState(false);
  const [recent, setRecent] = useState<any[]>([]);
  const [recentError, setRecentError] = useState<string | null>(null);

  const loadRecent = useCallback(async () => {
    if (!allowed) return;
    setRecentError(null);
    try {
      setRecent(await adminGetAdvisories(10));
    } catch (e: any) {
      setRecentError(e?.message || 'Could not load recent advisories.');
    }
  }, [allowed]);

  useEffect(() => {
    if (!allowed) return;
    loadRecent();
  }, [allowed, loadRecent]);

  const send = async () => {
    if (sending) return;
    if (!title.trim() || !body.trim()) {
      appAlert('Missing details', 'Title and message are required.');
      return;
    }
    const trimmedDays = days.trim();
    let expiresAt: string | null = null;
    if (trimmedDays) {
      if (!/^\d+$/.test(trimmedDays)) {
        appAlert('Invalid expiry', 'Enter a whole number of days between 1 and 365, or leave blank.');
        return;
      }
      const d = parseInt(trimmedDays, 10);
      if (d < 1 || d > 365) {
        appAlert('Invalid expiry', 'Expiry must be between 1 and 365 days.');
        return;
      }
      expiresAt = new Date(Date.now() + d * 86400_000).toISOString();
    }

    setSending(true);
    try {
      await adminSendAdvisory({
        title: title.trim(),
        body: body.trim(),
        category,
        priority,
        barangay: barangay || null,
        expires_at: expiresAt,
      });
      setTitle('');
      setBody('');
      setDays('');
      appAlert('Advisory sent', 'Residents will see it in their notifications.');
      loadRecent();
    } catch (e: any) {
      appAlert('Could not send', e?.message || 'Please try again.');
    } finally {
      setSending(false);
    }
  };

  if (checking) {
    return (
      <View style={[styles.screen, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (!allowed) return null;

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <ScreenHeader
        title="Send advisory"
        subtitle="Bantay Presyo & public notices"
        fallbackHref="/(tabs)/admin"
      />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 24) + 24 }}
          keyboardShouldPersistTaps="handled"
        >
          <SectionLabel>Message</SectionLabel>
          <Card>
            <Field label="Title" required value={title} onChangeText={setTitle} placeholder="e.g. New price cap for rice" />
            <Field label="Message" required value={body} onChangeText={setBody} multiline placeholder="Details residents should know..." />
          </Card>

          <SectionLabel>Type & priority</SectionLabel>
          <Card style={{ gap: 12 }}>
            <ChipGroup value={category} onChange={setCategory} options={Object.entries(ADVISORY_CATEGORIES).map(([v, l]) => ({ value: v, label: l }))} />
            <ChipGroup value={priority} onChange={setPriority} options={Object.entries(ADVISORY_PRIORITIES).map(([v, l]) => ({ value: v, label: l }))} />
          </Card>

          <SectionLabel>Audience</SectionLabel>
          <Card>
            <ChipGroup
              value={barangay}
              onChange={setBarangay}
              options={[{ value: '', label: 'All barangays' }, ...BARANGAYS.map((b) => ({ value: b, label: b }))]}
            />
            <View style={{ height: 12 }} />
            <Field label="Expires after (days)" value={days} onChangeText={setDays} keyboardType="number-pad" hint="Optional. Leave empty to keep it active." />
          </Card>

          <Button title="Send advisory" icon="megaphone" loading={sending} onPress={send} style={{ marginTop: 16 }} />

          <SectionLabel>Recent advisories</SectionLabel>
          <View style={{ gap: 8 }}>
            {recentError ? <Text style={[styles.muted, { color: COLORS.bad }]}>{recentError}</Text> : null}
            {!recentError && recent.length === 0 ? <Text style={styles.muted}>No advisories sent yet.</Text> : null}
            {recent.map((a) => (
              <Card key={a.id} style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <StatusPill label={ADVISORY_CATEGORIES[a.category] || a.category} tone="info" />
                  <StatusPill label={ADVISORY_PRIORITIES[a.priority] || a.priority} tone={PRIORITY_TONE[a.priority] || 'muted'} />
                </View>
                <Text style={styles.title}>{a.title}</Text>
                <Text style={styles.body} numberOfLines={3}>{a.body}</Text>
                <Text style={styles.muted}>
                  {a.barangay || 'All barangays'} • {new Date(a.created_at).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}
                </Text>
              </Card>
            ))}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  title: { fontSize: 14.5, fontFamily: FONTS.bold, color: COLORS.ink },
  body: { fontSize: 12.5, fontFamily: FONTS.medium, color: COLORS.inkSecondary, lineHeight: 18 },
  muted: { fontSize: 11.5, fontFamily: FONTS.medium, color: COLORS.muted },
});
