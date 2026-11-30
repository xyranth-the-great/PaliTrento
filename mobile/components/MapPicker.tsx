import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';
import * as Location from 'expo-location';
import { Ionicons } from '@expo/vector-icons';
import { appAlert } from '../lib/alert';
import { TRENTO_CENTER } from '../lib/constants';
import { COLORS, FONTS, RADIUS } from '../lib/theme';

const NativeWebView = WebView as unknown as React.ComponentType<any>;
const isWeb = Platform.OS === 'web';

interface MapPickerProps {
  lat: number | null;
  lng: number | null;
  onChange: (lat: number, lng: number) => void;
}

function isFiniteCoord(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function MapPicker({ lat, lng, onChange }: MapPickerProps) {
  const webRef = useRef<any>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [locating, setLocating] = useState(false);
  const [mapReady, setMapReady] = useState(false);

  const validPin = isFiniteCoord(lat) && isFiniteCoord(lng);

  // Build HTML once; later pin moves are pushed via injectJavaScript (native) or postMessage (web)
  const html = useMemo(() => {
    const startLat = validPin ? lat : TRENTO_CENTER.lat;
    const startLng = validPin ? lng : TRENTO_CENTER.lng;
    const hasPin = validPin;
    return `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body,#map{margin:0;padding:0;width:100%;height:100%;background:#e8efe9}</style>
</head><body><div id="map"></div><script>
var map = L.map('map',{zoomControl:true}).setView([${startLat},${startLng}], ${hasPin ? 17 : 14});
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19}).addTo(map);
var pin = ${hasPin ? `L.circleMarker([${startLat},${startLng}],{radius:10,color:'#112B1A',weight:3,fillColor:'#F0A030',fillOpacity:1}).addTo(map)` : 'null'};
function emit(payload){
  var raw = JSON.stringify(payload);
  if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
    window.ReactNativeWebView.postMessage(raw);
  } else if (window.parent && window.parent !== window) {
    window.parent.postMessage(raw, '*');
  }
}
function setPin(la,ln,fly){
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
  if(pin){pin.setLatLng([la,ln]);}else{pin=L.circleMarker([la,ln],{radius:10,color:'#112B1A',weight:3,fillColor:'#F0A030',fillOpacity:1}).addTo(map);}
  if(fly){map.flyTo([la,ln],17,{duration:0.6});}
}
window.setPin = setPin;
window.addEventListener('message', function(ev) {
  try {
    var d = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
    if (d && d.type === 'setPin' && Number.isFinite(d.lat) && Number.isFinite(d.lng)) {
      setPin(d.lat, d.lng, Boolean(d.fly));
    }
  } catch (e) {}
});
map.on('click',function(e){
  setPin(e.latlng.lat,e.latlng.lng,false);
  emit({source:'mapPicker',lat:e.latlng.lat,lng:e.latlng.lng});
});
</script></body></html>`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pushPinToMap = (la: number, ln: number, fly: boolean) => {
    if (!Number.isFinite(la) || !Number.isFinite(ln)) return;
    if (isWeb) {
      iframeRef.current?.contentWindow?.postMessage(
        JSON.stringify({ type: 'setPin', lat: la, lng: ln, fly }),
        '*'
      );
    } else {
      webRef.current?.injectJavaScript(`window.setPin && window.setPin(${la}, ${ln}, ${fly ? 'true' : 'false'}); true;`);
    }
  };

  // Sync asynchronously loaded store coordinates (e.g. Store Setup editing an existing store)
  useEffect(() => {
    if (!mapReady || !validPin) return;
    pushPinToMap(lat, lng, true);
  }, [lat, lng, mapReady, validPin]);

  // Listen to iframe postMessage on Web
  useEffect(() => {
    if (!isWeb || typeof window === 'undefined') return;
    const handler = (ev: MessageEvent) => {
      try {
        const msg = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
        if (
          msg?.source === 'mapPicker' &&
          typeof msg.lat === 'number' &&
          Number.isFinite(msg.lat) &&
          typeof msg.lng === 'number' &&
          Number.isFinite(msg.lng)
        ) {
          onChangeRef.current(msg.lat, msg.lng);
        }
      } catch {}
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  const useMyLocation = async () => {
    if (locating) return;
    setLocating(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        appAlert(
          'Location permission needed',
          'Allow location access in your device settings to pin your current store location.'
        );
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const { latitude, longitude } = pos.coords;
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        onChange(latitude, longitude);
        pushPinToMap(latitude, longitude, true);
      }
    } catch (e: any) {
      appAlert(
        'Location unavailable',
        e?.message || 'Could not read GPS position. Make sure Location Services are turned on, or tap the map manually.'
      );
    } finally {
      setLocating(false);
    }
  };

  return (
    <View>
      <View style={styles.mapWrap}>
        {isWeb ? (
          React.createElement('iframe', {
            ref: iframeRef,
            title: 'Store location picker map',
            srcDoc: html,
            onLoad: () => setMapReady(true),
            style: { width: '100%', height: '100%', border: 'none', display: 'block' },
          })
        ) : (
          <NativeWebView
            ref={webRef}
            source={{ html }}
            originWhitelist={['*']}
            style={{ flex: 1 }}
            nestedScrollEnabled
            onLoadEnd={() => setMapReady(true)}
            onMessage={(e: WebViewMessageEvent) => {
              try {
                const msg = JSON.parse(e.nativeEvent.data);
                if (
                  typeof msg.lat === 'number' &&
                  Number.isFinite(msg.lat) &&
                  typeof msg.lng === 'number' &&
                  Number.isFinite(msg.lng)
                ) {
                  onChange(msg.lat, msg.lng);
                }
              } catch {}
            }}
          />
        )}
        <Pressable
          onPress={useMyLocation}
          disabled={locating}
          style={[styles.gpsBtn, locating && { opacity: 0.7 }]}
          accessibilityLabel="Use my location"
        >
          {locating ? (
            <ActivityIndicator size="small" color={COLORS.primary} />
          ) : (
            <Ionicons name="locate" size={20} color={COLORS.primary} />
          )}
        </Pressable>
      </View>
      <Text style={styles.coords}>
        {validPin
          ? `Pinned at ${lat.toFixed(5)}, ${lng.toFixed(5)}`
          : 'Tap the map to pin your store, or use your location.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  mapWrap: { height: 220, borderRadius: RADIUS.md, overflow: 'hidden', borderWidth: 1, borderColor: COLORS.line },
  gpsBtn: { position: 'absolute', right: 10, bottom: 10, width: 40, height: 40, borderRadius: 20, backgroundColor: COLORS.white, alignItems: 'center', justifyContent: 'center', elevation: 4 },
  coords: { fontSize: 11.5, fontFamily: FONTS.medium, color: COLORS.muted, marginTop: 7 },
});
