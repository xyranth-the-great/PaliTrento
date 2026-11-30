import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Share, StyleSheet, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { appAlert } from '../../lib/alert';
import {
  buildChatHistoryExport,
  buildPersonalDataExport,
  DEFAULT_PRIVACY_PREFS,
  loadPrivacyPrefs,
  PrivacyPreferences,
  savePrivacyPrefs,
} from '../../lib/settings';
import { Button, Card, SectionLabel } from '../ui';
import { COLORS, FONTS, RADIUS } from '../../lib/theme';

interface Props {
  userId?: string;
  email?: string | null;
}

function downloadTextOnWeb(filename: string, text: string): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

export function PrivacyTab({ userId, email }: Props) {
  const [prefs, setPrefs] = useState<PrivacyPreferences>({ ...DEFAULT_PRIVACY_PREFS });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exportingData, setExportingData] = useState(false);
  const [exportingChat, setExportingChat] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    loadPrivacyPrefs(userId)
      .then((loaded) => {
        if (active) setPrefs(loaded);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [userId]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await savePrivacyPrefs(prefs, userId);
      appAlert('Saved', 'Your privacy preferences have been saved on this device.');
    } catch (e: any) {
      appAlert('Could not save', e?.message || 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleExportData = async () => {
    if (!userId || exportingData) return;
    setExportingData(true);
    try {
      const res = await buildPersonalDataExport(userId, email);
      if (Platform.OS === 'web') {
        if (downloadTextOnWeb('palitrento-personal-data.txt', res.text)) {
          appAlert('Export ready', 'Your personal data file has been downloaded.');
        } else {
          appAlert('Export failed', 'Could not trigger browser download right now.');
        }
      } else {
        await Share.share({
          title: 'PaliTrento Personal Data Export',
          message: res.text,
        });
      }
    } catch (e: any) {
      appAlert('Export failed', e?.message || 'Could not export your data right now.');
    } finally {
      setExportingData(false);
    }
  };

  const handleExportChat = async () => {
    if (!userId || exportingChat) return;
    setExportingChat(true);
    try {
      const res = await buildChatHistoryExport(userId, email);
      if (res.messagesCount === 0) {
        appAlert('No chat history', 'You do not have any order chat messages to export yet.');
        return;
      }
      if (Platform.OS === 'web') {
        if (downloadTextOnWeb('palitrento-chat-history.txt', res.text)) {
          appAlert('Export ready', 'Your chat history file has been downloaded.');
        } else {
          appAlert('Export failed', 'Could not trigger browser download right now.');
        }
      } else {
        await Share.share({
          title: 'PaliTrento Chat History',
          message: res.text,
        });
      }
    } catch (e: any) {
      appAlert('Export failed', e?.message || 'Could not export chat history right now.');
    } finally {
      setExportingChat(false);
    }
  };

  if (loading) {
    return <ActivityIndicator size="large" color={COLORS.primary} style={{ marginTop: 32 }} />;
  }

  return (
    <View>
      <SectionLabel>Visibility & Data Sharing</SectionLabel>
      <Card style={{ paddingVertical: 4 }}>
        <ToggleRow
          title="Show my name in chat"
          description="Display your full name to buyers and sellers in chat. If off, shows only your first name."
          value={prefs.show_name}
          onValueChange={(v) => setPrefs((p) => ({ ...p, show_name: v }))}
        />
        <ToggleRow
          title="Show my barangay"
          description="Let other users see your barangay on your profile and in chat."
          value={prefs.show_barangay}
          onValueChange={(v) => setPrefs((p) => ({ ...p, show_barangay: v }))}
        />
        <ToggleRow
          title="Allow stores to contact me"
          description="Enable stores to message you about order updates and promotions."
          value={prefs.store_contact}
          onValueChange={(v) => setPrefs((p) => ({ ...p, store_contact: v }))}
        />
        <ToggleRow
          title="Analytics tracking"
          description="Help improve PaliTrento by allowing anonymous usage analytics."
          value={prefs.analytics}
          onValueChange={(v) => setPrefs((p) => ({ ...p, analytics: v }))}
        />
        <ToggleRow
          title="Data sharing with Admin"
          description="Share anonymized order data with the Municipality of Trento for price monitoring."
          value={prefs.lgu_data}
          onValueChange={(v) => setPrefs((p) => ({ ...p, lgu_data: v }))}
          last
        />
      </Card>

      <View style={styles.noteBox}>
        <Ionicons name="information-circle-outline" size={16} color={COLORS.primary} />
        <Text style={styles.noteText}>
          These preferences are saved locally on this device for your account.
        </Text>
      </View>

      <Button
        title="Save privacy settings"
        icon="checkmark"
        loading={saving}
        onPress={handleSave}
        style={{ marginTop: 12 }}
      />

      <SectionLabel>Your Data</SectionLabel>
      <Card style={{ gap: 10 }}>
        <Text style={styles.dataHint}>
          Access or share a copy of your profile details, order summary, and chat transcripts anytime.
        </Text>
        <View style={styles.btnRow}>
          <Button
            title="Export my data"
            icon="download-outline"
            variant="soft"
            small
            loading={exportingData}
            disabled={exportingChat}
            onPress={handleExportData}
            style={{ flex: 1 }}
          />
          <Button
            title="Chat history"
            icon="chatbubbles-outline"
            variant="outline"
            small
            loading={exportingChat}
            disabled={exportingData}
            onPress={handleExportChat}
            style={{ flex: 1 }}
          />
        </View>
      </Card>
    </View>
  );
}

function ToggleRow({
  title,
  description,
  value,
  onValueChange,
  last,
}: {
  title: string;
  description: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  last?: boolean;
}) {
  return (
    <View style={[styles.row, !last && styles.rowBorder]}>
      <View style={{ flex: 1, paddingRight: 10 }}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowDesc}>{description}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: COLORS.line, true: '#94C5A3' }}
        thumbColor={value ? COLORS.primary : '#FFFFFF'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  rowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: COLORS.lineSubtle,
  },
  rowTitle: { fontSize: 13.5, fontFamily: FONTS.bold, color: COLORS.ink },
  rowDesc: { fontSize: 11.5, fontFamily: FONTS.medium, color: COLORS.muted, marginTop: 2, lineHeight: 16.5 },
  dataHint: { fontSize: 12, fontFamily: FONTS.medium, color: COLORS.muted, lineHeight: 17.5 },
  btnRow: { flexDirection: 'row', gap: 8 },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.primarySoft,
    borderRadius: RADIUS.md,
    padding: 12,
    marginTop: 12,
  },
  noteText: { flex: 1, fontSize: 11.5, fontFamily: FONTS.medium, color: COLORS.primary, lineHeight: 17 },
});
