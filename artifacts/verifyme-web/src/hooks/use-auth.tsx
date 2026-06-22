import { useState, useEffect } from 'react';
import { useLocation } from 'wouter';

export function useAuth() {
  const [token, setToken] = useState<string | null>(localStorage.getItem('verifyme_token'));
  const [, setLocation] = useLocation();

  const login = (newToken: string) => {
    localStorage.setItem('verifyme_token', newToken);
    setToken(newToken);
  };

  const logout = () => {
    localStorage.removeItem('verifyme_token');
    setToken(null);
    setLocation('/login');
  };

  return { token, login, logout, isAuthenticated: !!token };
}
