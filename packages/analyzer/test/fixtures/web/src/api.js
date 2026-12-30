const BASE = import.meta.env.VITE_API ?? 'http://localhost:4000/api/v1';

async function request(method, path, body) {
  const res = await fetch(BASE + path, { method, body: JSON.stringify(body) });
  return res.json();
}
const get = (path) => request('GET', path);
const query = (params) => (params ? `?${new URLSearchParams(params)}` : '');

export const api = {
  me: () => get('/auth/me'),
  login: (email) => request('POST', '/auth/login', { email }),
  products: (params) => request('GET', `/products${query(params)}`),
  addProduct: (body) => request('POST', '/products', body),
  product: (id) => get(`/products/${id}`),
  stats: () => get('/products/stats'),
  weather: () => fetch('https://api.weather.test/products').then((r) => r.json()),
};
