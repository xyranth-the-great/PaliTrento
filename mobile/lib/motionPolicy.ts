import { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import * as Battery from 'expo-battery';

export interface MotionPolicyState {
  appActive: boolean;
  reduceMotion: boolean;
  lowPower: boolean;
}

type Listener = (state: MotionPolicyState) => void;

let state: MotionPolicyState = {
  appActive: AppState.currentState === 'active',
  reduceMotion: false,
  lowPower: false,
};

const listeners = new Set<Listener>();
let subscribed = false;

function emit() {
  const snapshot = { ...state };
  listeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {}
  });
}

function initSingleton() {
  if (subscribed) return;
  subscribed = true;

  AccessibilityInfo.isReduceMotionEnabled()
    .then((enabled) => {
      const next = Boolean(enabled);
      if (state.reduceMotion !== next) {
        state = { ...state, reduceMotion: next };
        emit();
      }
    })
    .catch(() => {});

  try {
    AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      const next = Boolean(enabled);
      if (state.reduceMotion !== next) {
        state = { ...state, reduceMotion: next };
        emit();
      }
    });
  } catch {}

  try {
    AppState.addEventListener('change', (nextState) => {
      const next = nextState === 'active';
      if (state.appActive !== next) {
        state = { ...state, appActive: next };
        emit();
      }
    });
  } catch {}

  // expo-battery's native event emitter is not available on Web (throws ExpoBattery.default.addListener is not a function)
  if (Platform.OS !== 'web') {
    try {
      if (typeof Battery.isLowPowerModeEnabledAsync === 'function') {
        Battery.isLowPowerModeEnabledAsync()
          .then((enabled) => {
            const next = Boolean(enabled);
            if (state.lowPower !== next) {
              state = { ...state, lowPower: next };
              emit();
            }
          })
          .catch(() => {});
      }
      if (typeof Battery.addLowPowerModeListener === 'function') {
        Battery.addLowPowerModeListener((e) => {
          const next = Boolean(e?.lowPowerMode);
          if (state.lowPower !== next) {
            state = { ...state, lowPower: next };
            emit();
          }
        });
      }
    } catch {}
  }
}

/**
 * Shared singleton motion-policy hook.
 * Avoids per-instance AccessibilityInfo / AppState / Battery listener storms and
 * safely guards expo-battery on Web.
 */
export function useMotionPolicy(enabled = true): MotionPolicyState {
  const [current, setCurrent] = useState<MotionPolicyState>(state);

  useEffect(() => {
    if (!enabled) return;
    initSingleton();
    setCurrent(state);
    const handler: Listener = (next) => setCurrent(next);
    listeners.add(handler);
    return () => {
      listeners.delete(handler);
    };
  }, [enabled]);

  return current;
}

export function useMotionAllowed(enabled = true): boolean {
  const policy = useMotionPolicy(enabled);
  return enabled && policy.appActive && !policy.reduceMotion && !policy.lowPower;
}
