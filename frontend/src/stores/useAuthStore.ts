import { create } from 'zustand';

export type UserRole = 'customer' | 'operator' | 'auditor' | 'admin';

export interface User {
  id: string;
  email: string | null;
  phone: string | null;
  fullName: string;
  role: UserRole;
  accountNumber?: string;
}

interface AuthState {
  token: string | null;
  user: User | null;
  setToken: (token: string) => void;
  setUser: (user: User) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  token: localStorage.getItem('accessToken'),
  user: null,

  setToken: (token: string) => {
    localStorage.setItem('accessToken', token);
    localStorage.removeItem('userInfo');
    set({ token, user: null });
  },

  setUser: (user: User) => {
    localStorage.setItem('userInfo', JSON.stringify(user));
    set({ user });
  },

  logout: () => {
    localStorage.removeItem('accessToken');
    localStorage.removeItem('userInfo');
    set({ token: null, user: null });
  },
}));
