import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import qrcode from 'qrcode-generator';
import { COLORS, FONTS } from '../lib/theme';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  color?: string;
  backgroundColor?: string;
  quietZone?: number;
}

export function QrCodeSvg({
  value,
  size = 220,
  color = '#1B4329',
  backgroundColor = '#FFFFFF',
  quietZone = 3,
}: QrCodeSvgProps) {
  const result = useMemo(() => {
    try {
      const qr = qrcode(0, 'M');
      qr.addData(value || 'https://palitrento.online');
      qr.make();
      const count = qr.getModuleCount();
      const parts: string[] = [];
      for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
          if (qr.isDark(r, c)) {
            const x = c + quietZone;
            const y = r + quietZone;
            parts.push(`M${x},${y}h1.02v1.02h-1.02z`);
          }
        }
      }
      return {
        pathData: parts.join(''),
        totalSize: count + quietZone * 2,
        failed: false,
      };
    } catch {
      return { pathData: '', totalSize: 21, failed: true };
    }
  }, [quietZone, value]);

  if (result.failed) {
    return (
      <View style={[styles.wrap, { width: size, height: size, backgroundColor }]}>
        <Text style={styles.fallbackText}>QR unavailable</Text>
      </View>
    );
  }

  return (
    <View style={[styles.wrap, { width: size, height: size, backgroundColor }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${result.totalSize} ${result.totalSize}`}>
        <Rect x={0} y={0} width={result.totalSize} height={result.totalSize} fill={backgroundColor} />
        <Path d={result.pathData} fill={color} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  fallbackText: {
    fontSize: 12,
    fontFamily: FONTS.semibold,
    color: COLORS.muted,
  },
});
