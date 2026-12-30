import { lazy } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import Home from './pages/Home';
import { ProductPage, ProductsPage } from './pages/Products';
import LoginPage from './pages/Login';

const Reports = lazy(() => import('./pages/Reports'));
const Audit = lazy(() => import('./pages/Reports').then((m) => ({ default: m.AuditPage })));

const Layout = () => <main><Outlet /></main>;
function RequireUser({ children }) {
  const { user } = useAuth();
  return user ? children : <Navigate to="/login" />;
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="products">
              <Route index element={<RequireUser><ProductsPage /></RequireUser>} />
              <Route path=":id" element={<ProductPage />} />
            </Route>
            <Route path="reports" element={<Reports />} />
            <Route path="audit" element={<Audit />} />
          </Route>
          <Route path="/old" element={<Navigate to="/" />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
