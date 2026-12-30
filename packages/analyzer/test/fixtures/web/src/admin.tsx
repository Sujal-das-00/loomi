import { createBrowserRouter } from 'react-router-dom';
import { AuditPage } from './pages/Reports';

const Shell = () => <div>admin</div>;
const inner = [{ path: 'audit', Component: AuditPage }];
export const router = createBrowserRouter([{ path: '/admin', element: <Shell />, children: [...inner, { path: 'late', lazy: () => import('./pages/Reports') }] }]);
