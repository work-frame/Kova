import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { LoginCredentials, Order, RegisterPayload, UserProfile } from '@/types';
import { authService } from '@/services/authService';
import { MOCK_USER } from '@/mocks/orders';

const STORAGE_KEY = 'kova_auth_v1';
const RECENT_ORDER_KEY = 'kova_recent_orders_v1';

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
    return JSON.parse(raw) as UserProfile;
  } catch {
    return null;
  }
}

function readStoredOrders(): Order[] {
  try {
    const raw = localStorage.getItem(RECENT_ORDER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(readStoredUser);
  const [recentOrders, setRecentOrders] = useState<Order[]>(readStoredOrders);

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
      localStorage.setItem(RECENT_ORDER_KEY, JSON.stringify(recentOrders));
    } catch {
      // ignore
    }
  }, [recentOrders]);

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
    setUser((prev) => (prev ? { ...prev, ...updates } : prev));
  }, []);

  const recordOrder = useCallback((order: Order) => {
    setRecentOrders((prev) => [order, ...prev]);
  }, []);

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
