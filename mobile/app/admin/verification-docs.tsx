import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { appAlert } from '../../lib/alert';
import { useRequireRole } from '../../lib/guards';
import {
  AdminBusinessDocument,
  adminGetBusinessDocuments,
  adminGetBusinessDocumentUrl,
  DOC_STATUS_META,
  DOC_TYPE_LABELS,
  formatAdminDate,
} from '../../lib/admin';
import { Button, Card, Chip, EmptyState, ScreenHeader, StatusPill } from '../../components/ui';
import { COLORS, FONTS, RADIUS, SHADOW } from '../../lib/theme';

export default function AdminVerificationDocsScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { allowed, checking } = useRequireRole('admin');

  const [docs, setDocs] = useState<AdminBusinessDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  // Viewer modal state
  const [activeDoc, setActiveDoc] = useState<AdminBusinessDocument | null>(null);
  const [signedUrl, setSignedUrl] = useState<string | null>(null);
  const [loadingUrl, setLoadingUrl] = useState(false);

  const listReqIdRef = useRef(0);
  const urlReqIdRef = useRef(0);

  const load = useCallback(async () => {
    if (!allowed) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const reqId = ++listReqIdRef.current;
    setErrorMsg(null);
    try {
      const next = await adminGetBusinessDocuments({
        documentType: typeFilter || undefined,
        status: statusFilter || undefined,
      });
      if (reqId === listReqIdRef.current) setDocs(next);
    } catch (e: any) {
      if (reqId === listReqIdRef.current) {
        setErrorMsg(e?.message || 'Could not load business verification documents.');
      }
    } finally {
      if (reqId === listReqIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [allowed, statusFilter, typeFilter]);

  useEffect(() => {
    if (!allowed) return;
    setLoading(true);
    load();
  }, [allowed, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) => {
      const hay = `${d.stores?.business_name || ''} ${d.stores?.trn_code || ''} ${d.document_type} ${d.file_name || ''}`;
      return hay.toLowerCase().includes(q);
    });
  }, [docs, search]);

  const openModal = async (doc: AdminBusinessDocument) => {
    const reqId = ++urlReqIdRef.current;
    setActiveDoc(doc);
    setSignedUrl(null);
    if (doc.file_path) {
      setLoadingUrl(true);
      try {
        const url = await adminGetBusinessDocumentUrl(doc.file_path);
        if (reqId === urlReqIdRef.current) setSignedUrl(url);
      } catch {
        if (reqId === urlReqIdRef.current) setSignedUrl(null);
      } finally {
        if (reqId === urlReqIdRef.current) setLoadingUrl(false);
      }
    } else {
      setLoadingUrl(false);
    }
  };

  const closeModal = () => {
    urlReqIdRef.current += 1;
    setActiveDoc(null);
    setSignedUrl(null);
    setLoadingUrl(false);
  };

  const openExternalUrl = (url: string) => {
    Linking.openURL(url).catch(() => {
      appAlert('Could not open file', 'No browser or document viewer is available for this link.');
    });
  };

  if (checking) {
    return (
      <View style={[styles.screen, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (!allowed) return null;

  const isImage = Boolean(activeDoc?.mime_type?.startsWith('image/'));

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <ScreenHeader
        title="Verification documents"
        subtitle={`${filtered.length} archived record${filtered.length === 1 ? '' : 's'}`}
        fallbackHref="/(tabs)/admin"
      />

      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 24) + 16 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              load();
            }}
            colors={[COLORS.primary]}
          />
        }
      >
        <View style={styles.infoBanner}>
          <Ionicons name="information-circle-outline" size={17} color={COLORS.primary} />
          <Text style={styles.infoText}>
            This archive shows uploaded compliance files. Approve or decline permits directly on each store's review screen.
          </Text>
        </View>

        <View style={styles.searchWrap}>
          <Ionicons name="search" size={17} color={COLORS.muted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search store name or TRN..."
            placeholderTextColor={COLORS.muted}
            style={styles.searchInput}
          />
          {search.length > 0 ? (
            <Pressable onPress={() => setSearch('')} hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={COLORS.muted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 7, paddingTop: 12, paddingBottom: 6 }}
        >
          {[
            ['', 'All types'],
            ['BARANGAY_CLEARANCE', 'Barangay Clearance'],
            ['CEDULA', 'Cedula'],
            ['BUSINESS_PERMIT', 'Business Permit'],
          ].map(([val, label]) => (
            <Chip
              key={val || 'all-types'}
              label={label}
              active={typeFilter === val}
              onPress={() => setTypeFilter(val)}
            />
          ))}
        </ScrollView>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 7, paddingBottom: 12 }}
        >
          {[
            ['', 'All statuses'],
            ['PENDING_REVIEW', 'Pending Review'],
            ['APPROVED', 'Approved'],
            ['REJECTED', 'Rejected'],
          ].map(([val, label]) => (
            <Chip
              key={val || 'all-status'}
              label={label}
              active={statusFilter === val}
              onPress={() => setStatusFilter(val)}
            />
          ))}
        </ScrollView>

        {loading ? (
          <ActivityIndicator size="large" color={COLORS.primary} style={{ marginTop: 32 }} />
        ) : errorMsg ? (
          <EmptyState
            icon="document-text-outline"
            title="Could not load documents"
            text={errorMsg}
            action={<Button title="Retry" variant="soft" small onPress={load} style={{ marginTop: 8 }} />}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon="folder-open-outline"
            title="No documents found"
            text="No business verification documents match your current filter. Permits uploaded on store submissions can be reviewed directly from Store Verification."
          />
        ) : (
          <View style={{ gap: 10 }}>
            {filtered.map((doc) => {
              const st = DOC_STATUS_META[doc.status] || { label: doc.status, tone: 'warn' as const };
              return (
                <Card key={doc.id} style={{ gap: 8 }}>
                  <View style={styles.cardHead}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.storeTitle} numberOfLines={1}>
                        {doc.stores?.business_name || 'Unknown Store'}
                      </Text>
                      <Text style={styles.docMeta} numberOfLines={1}>
                        {doc.stores?.trn_code || 'No TRN'} •{' '}
                        {DOC_TYPE_LABELS[doc.document_type] || doc.document_type}
                      </Text>
                    </View>
                    <StatusPill label={st.label} tone={st.tone} />
                  </View>

                  <Text style={styles.dateText}>
                    Submitted: {formatAdminDate(doc.submitted_at)}
                    {doc.file_name ? ` • ${doc.file_name}` : ''}
                  </Text>

                  {doc.status === 'REJECTED' && doc.rejection_reason ? (
                    <View style={styles.rejectBox}>
                      <Text style={styles.rejectText}>Rejected: {doc.rejection_reason}</Text>
                    </View>
                  ) : null}

                  <View style={styles.btnRow}>
                    <Button
                      title="View file"
                      icon="eye-outline"
                      variant="outline"
                      small
                      onPress={() => openModal(doc)}
                      style={{ flex: 1 }}
                    />
                    {doc.store_id ? (
                      <Button
                        title="Review on store page"
                        icon="storefront-outline"
                        variant="soft"
                        small
                        onPress={() =>
                          router.push({ pathname: '/admin/store/[id]', params: { id: doc.store_id } })
                        }
                        style={{ flex: 1 }}
                      />
                    ) : null}
                  </View>
                </Card>
              );
            })}
          </View>
        )}
      </ScrollView>

      {/* Document Viewer Modal */}
      <Modal
        visible={Boolean(activeDoc)}
        transparent
        statusBarTranslucent
        animationType="slide"
        onRequestClose={closeModal}
      >
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <Pressable style={styles.backdrop} onPress={closeModal} />
          <View style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
            <View style={styles.grabber} />
            {activeDoc ? (
              <ScrollView style={{ maxHeight: 540 }}>
                <Text style={styles.sheetTitle}>
                  {DOC_TYPE_LABELS[activeDoc.document_type] || activeDoc.document_type}
                </Text>
                <Text style={styles.sheetSub}>
                  {activeDoc.stores?.business_name || 'Store'} ({activeDoc.stores?.trn_code || '—'})
                </Text>

                <View style={styles.previewBox}>
                  {loadingUrl ? (
                    <ActivityIndicator color={COLORS.primary} />
                  ) : signedUrl && isImage ? (
                    <Image source={{ uri: signedUrl }} style={styles.previewImg} resizeMode="contain" />
                  ) : signedUrl ? (
                    <View style={{ alignItems: 'center', gap: 10 }}>
                      <Ionicons name="document-text-outline" size={34} color={COLORS.primary} />
                      <Text style={styles.docMeta}>
                        {activeDoc.file_name || 'Submitted PDF / Document'}
                      </Text>
                      <Button
                        title="Open document in browser"
                        icon="open-outline"
                        variant="soft"
                        small
                        onPress={() => openExternalUrl(signedUrl)}
                      />
                    </View>
                  ) : (
                    <Text style={styles.docMeta}>No preview file available.</Text>
                  )}
                </View>

                <View style={styles.modalBtnRow}>
                  <Button
                    title="Close"
                    variant="outline"
                    onPress={closeModal}
                    style={{ flex: 1 }}
                  />
                  {activeDoc.store_id ? (
                    <Button
                      title="Open store review"
                      variant="primary"
                      onPress={() => {
                        const sid = activeDoc.store_id;
                        closeModal();
                        router.push({ pathname: '/admin/store/[id]', params: { id: sid } });
                      }}
                      style={{ flex: 1 }}
                    />
                  ) : null}
                </View>
              </ScrollView>
            ) : null}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.bg },
  infoBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: COLORS.primarySoft,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: '#C5DEC9',
    padding: 11,
    marginBottom: 12,
  },
  infoText: { flex: 1, fontSize: 12, fontFamily: FONTS.medium, color: COLORS.primary, lineHeight: 17 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    height: 46,
    ...SHADOW.card,
  },
  searchInput: { flex: 1, fontSize: 13.5, fontFamily: FONTS.medium, color: COLORS.ink },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  storeTitle: { fontSize: 14.5, fontFamily: FONTS.extrabold, color: COLORS.ink },
  docMeta: { fontSize: 12, fontFamily: FONTS.medium, color: COLORS.muted, marginTop: 2 },
  dateText: { fontSize: 11, fontFamily: FONTS.medium, color: COLORS.muted },
  rejectBox: {
    backgroundColor: COLORS.badBg,
    borderRadius: RADIUS.sm,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  rejectText: { fontSize: 12, fontFamily: FONTS.medium, color: COLORS.bad },
  btnRow: { flexDirection: 'row', gap: 8 },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(17,29,21,0.45)',
  },
  sheet: {
    backgroundColor: COLORS.card,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
    paddingHorizontal: 18,
    paddingTop: 10,
    ...SHADOW.floating,
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.line,
    alignSelf: 'center',
    marginBottom: 12,
  },
  sheetTitle: { fontSize: 17.5, fontFamily: FONTS.extrabold, color: COLORS.ink },
  sheetSub: { fontSize: 12, fontFamily: FONTS.medium, color: COLORS.muted, marginTop: 2, marginBottom: 12 },
  previewBox: {
    minHeight: 190,
    backgroundColor: COLORS.bg,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.line,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    overflow: 'hidden',
  },
  previewImg: { width: '100%', height: 240, borderRadius: RADIUS.sm },
  modalBtnRow: { flexDirection: 'row', gap: 10, marginTop: 16 },
});
