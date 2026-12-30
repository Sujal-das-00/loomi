import { createContext, useContext } from 'react';

const ToastCtx = createContext<(text: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export const load = (id: string) => fetch(`/api/deals/${id}`);
export const status = () => fetch('/api/status');
