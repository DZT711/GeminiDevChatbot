export const storageService = {
  getItem(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      console.warn('localStorage setItem failed', e);
    }
  },
  removeItem(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.warn('localStorage removeItem failed', e);
    }
  },
  clear(): void {
    try {
      localStorage.clear();
    } catch (e) {
      console.warn('localStorage clear failed', e);
    }
  },
  
  // Specific getters/setters for typed access
  getSessionToken(): string | null {
    return this.getItem('session');
  },
  setSessionToken(token: string): void {
    this.setItem('session', token);
  },
  removeSessionToken(): void {
    this.removeItem('session');
  },
  
  clearUserSessionData(): void {
    this.removeItem('session');
    this.removeItem('devengine_user');
    this.removeItem('devengine_api_keys');
    this.removeItem('devengine_active_key_id');
    this.removeItem('devengine_sessions');
    this.removeItem('chat_sessions');
    this.removeItem('devengine_skills');
    this.removeItem('devengine_enabled_models');
    this.removeItem('devengine_last_model');
    this.removeItem('devgenie_planning_fixtures');
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
          const key = window.sessionStorage.key(i);
          if (key && key.startsWith('devgenie_recovery_v1:')) {
            window.sessionStorage.removeItem(key);
          }
        }
      }
    } catch {
      // ignore storage errors on logout
    }
  },
  
  getParsedItem<T>(key: string, defaultValue: T): T {
    const item = this.getItem(key);
    if (!item) return defaultValue;
    try {
      return JSON.parse(item);
    } catch {
      return defaultValue;
    }
  },
  setParsedItem<T>(key: string, value: T): void {
    this.setItem(key, JSON.stringify(value));
  }
};
