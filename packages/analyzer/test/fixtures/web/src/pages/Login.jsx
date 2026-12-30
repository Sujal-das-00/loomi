import { useAuth } from '../auth';

export default function LoginPage() {
  const { login } = useAuth();
  return <button onClick={login}>Sign in</button>;
}
