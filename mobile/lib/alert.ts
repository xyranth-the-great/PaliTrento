import { Alert, AlertButton, AlertOptions, Platform } from 'react-native';

/**
 * Cross-platform alert & confirmation helper.
 * On iOS/Android delegates to React Native's native Alert.alert.
 * On Web (where RN Web Alert.alert is a no-op), falls back to window.confirm / window.alert
 * and reliably invokes the matching button callback so destructive actions, log out, and
 * post-save redirects never fail silently.
 */
export function appAlert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions
): void {
  if (Platform.OS !== 'web') {
    Alert.alert(title, message, buttons, options);
    return;
  }

  const text = message ? `${title}\n\n${message}` : title;
  const list = buttons && buttons.length > 0 ? buttons : undefined;

  if (!list || list.length === 1) {
    if (typeof window !== 'undefined' && typeof window.alert === 'function') {
      window.alert(text);
    }
    list?.[0]?.onPress?.();
    return;
  }

  const cancelBtn = list.find((b) => b.style === 'cancel');
  const primaryBtn =
    list.find((b) => b.style === 'destructive') ||
    list.find((b) => b !== cancelBtn) ||
    list[list.length - 1];

  const confirmed =
    typeof window !== 'undefined' && typeof window.confirm === 'function'
      ? window.confirm(text)
      : false;

  if (confirmed) {
    primaryBtn?.onPress?.();
  } else {
    cancelBtn?.onPress?.();
  }
}
