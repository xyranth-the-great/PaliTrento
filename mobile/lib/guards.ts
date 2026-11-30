import { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { useAuth } from '../context/AuthContext';

export type AllowedRole = 'admin' | 'business_owner' | 'customer';

/**
 * Defensive screen-level authorization guard.
 * Prevents privileged screens from fetching backend data or rendering UI
 * before RootNavigator finishes redirecting unauthorized users.
 */
export function useRequireRole(requiredRole: AllowedRole | AllowedRole[]): {
  allowed: boolean;
  checking: boolean;
} {
  const router = useRouter();
  const { session, profile, profileLoaded, loading } = useAuth();
  const allowedRoles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];

  const checking = loading || (Boolean(session) && !profileLoaded);
  const allowed = Boolean(
    !checking && session && profile?.role && allowedRoles.includes(profile.role as AllowedRole)
  );

  useEffect(() => {
    if (checking) return;
    if (!session) {
      router.replace('/(auth)/login');
      return;
    }
    if (!allowed) {
      router.replace('/(tabs)');
    }
  }, [allowed, checking, router, session]);

  return { allowed, checking };
}
