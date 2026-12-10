import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { LoginCredentials, Order, RegisterPayload, UserProfile } from '@/types';
import { authService } from '@/services/authService';
import { MOCK_USER } from '@/mocks/orders';

const STORAGE_KEY = 'kova_auth_v1';
const RECENT_ORDER_KEY = 'kova_recent_orders_v2';
const GUEST_KEY = 'guest';

/** Orders placed in this browser, grouped by member id (guest checkouts under 'guest') */
type OrdersByMember = Record<string, Order[]>;

interface AuthContextValue {
  user: UserProfile | null;
  isAuthenticated: boolean;
  recentOrders: Order[];
  login: (credentials: LoginCredentials) => Promise<UserProfile>;
  loginAsDemoMember: () => void;
  register: (payload: RegisterPayload) => Promise<UserProfile>;
  logout: () => void;
  updateUser: (updates: Partial<UserProfile>) => void;
  recordOrder: (order: Order) => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function readStoredUser(): UserProfile | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as UserProfile;
    // Accounts created before per-member data inherited the demo member's
    // phone and USD preference; clear those so the customer fills their own.
    if (stored.id !== MOCK_USER.id) {
      if (stored.phone === '+1 (415) 890-4412') delete stored.phone;
      stored.preferences = { ...stored.preferences, preferredCurrency: 'NGN' };
    }
    return stored;
  } catch {
    return null;
  }
}

function readStoredOrders(): OrdersByMember {
  try {
    const raw = localStorage.getItem(RECENT_ORDER_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(readStoredUser);
  const [ordersByMember, setOrdersByMember] = useState<OrdersByMember>(readStoredOrders);
  const recentOrders = useMemo(
    () => (user ? ordersByMember[user.id] ?? [] : []),
    [user, ordersByMember]
  );

  useEffect(() => {
    try {
      if (user) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, [user]);

  useEffect(() => {
    try {
      localStorage.setItem(RECENT_ORDER_KEY, JSON.stringify(ordersByMember));
    } catch {
      // ignore
    }
  }, [ordersByMember]);

  const login = useCallback(async (credentials: LoginCredentials) => {
    const res = await authService.login(credentials);
    setUser(res.data.user);
    return res.data.user;
  }, []);

  const loginAsDemoMember = useCallback(() => {
    setUser(MOCK_USER);
  }, []);

  const register = useCallback(async (payload: RegisterPayload) => {
    const res = await authService.register(payload);
    setUser(res.data.user);
    return res.data.user;
  }, []);

  const logout = useCallback(() => {
    setUser(null);
  }, []);

  const updateUser = useCallback((updates: Partial<UserProfile>) => {
    setUser((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...updates };
      authService.rememberProfile(next);
      return next;
    });
  }, []);

  const recordOrder = useCallback((order: Order) => {
    const key = user?.id ?? GUEST_KEY;
    setOrdersByMember((prev) => ({ ...prev, [key]: [order, ...(prev[key] ?? [])] }));
  }, [user]);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: Boolean(user),
        recentOrders,
        login,
        loginAsDemoMember,
        register,
        logout,
        updateUser,
        recordOrder,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
