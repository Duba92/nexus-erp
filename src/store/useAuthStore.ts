import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { signOut } from 'firebase/auth';
import { auth } from '@/src/lib/firebase';
import { type User, type Company } from '@/src/lib/db';

export type SyncStatus = 'idle' | 'syncing' | 'error' | 'offline';

function stripUserSecrets(user: User | null): User | null {
  if (!user) return null;
  const clone: any = { ...user };
  delete clone.passwordHash;
  delete clone.password;
  delete clone.secret;
  return clone as User;
}

interface AuthState {
  currentUser: User | null;
  currentCompany: Company | null;
  isAuthenticated: boolean;
  syncStatus: SyncStatus;
  pendingSyncCount: number;
  failedSyncCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  setAuth: (user: User, company: Company | null) => void;
  updateUser: (user: User) => void;
  updateCompany: (company: Company | null) => void;
  setSyncMeta: (meta: Partial<Pick<AuthState, 'syncStatus' | 'pendingSyncCount' | 'failedSyncCount' | 'lastSyncedAt' | 'lastSyncError'>>) => void;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      currentUser: null,
      currentCompany: null,
      isAuthenticated: false,
      syncStatus: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'idle',
      pendingSyncCount: 0,
      failedSyncCount: 0,
      lastSyncedAt: null,
      lastSyncError: null,
      setAuth: (user, company) =>
        set({
          currentUser: stripUserSecrets(user),
          currentCompany: company,
          isAuthenticated: true,
        }),
      updateUser: (user) => set({ currentUser: stripUserSecrets(user) }),
      updateCompany: (company) => set({ currentCompany: company }),
      setSyncMeta: (meta) => set((state) => ({ ...state, ...meta })),
      logout: async () => {
        try {
          await signOut(auth);
        } catch (err) {
          console.warn('Firebase signOut warning:', err);
        }
        set({
          currentUser: null,
          currentCompany: null,
          isAuthenticated: false,
          pendingSyncCount: 0,
          failedSyncCount: 0,
          lastSyncError: null,
        });
      },
    }),
    {
      name: 'nexus-auth-storage',
      partialize: (state) => ({
        currentUser: stripUserSecrets(state.currentUser),
        currentCompany: state.currentCompany,
        isAuthenticated: state.isAuthenticated,
        lastSyncedAt: state.lastSyncedAt,
      }),
      onRehydrateStorage: () => (state) => {
        if (state?.currentUser) {
          state.currentUser = stripUserSecrets(state.currentUser);
        }
      },
    }
  )
);
