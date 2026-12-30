const BASE = 'http://localhost:4000/api';
const OTHER = 'https://api.partner.test';

const viaTemplate = (path: string) => fetch(`/api${path}`);
const viaConstant = (endpoint: string) => fetch(`${BASE}${endpoint}`);
const viaSum = (url: string) => fetch('/api' + url);
const viaEnv = (path: string) => fetch(`${import.meta.env.VITE_HOST}/api${path}`);
const viaPartner = (path: string) => fetch(`${OTHER}${path}`);

export const template = (id: string) => viaTemplate(`/deals/${id}`);
export const constant = (id: string) => viaConstant(`/deals/${id}`);
export const sum = (id: string) => viaSum(`/deals/${id}`);
export const fromEnv = (id: string) => viaEnv(`/deals/${id}`);
export const partner = (id: string) => viaPartner(`/deals/${id}`);
export const byQuery = (query: string) => fetch(`/api/admin/logs${query}`);
export const byId = (id: string) => fetch(`/api/deals/${id}`);
