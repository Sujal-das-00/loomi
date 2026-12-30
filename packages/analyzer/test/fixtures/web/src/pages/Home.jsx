import { api } from '../api';

// A folder called pages is not Next.js by itself.
export default function Home() {
  return <button onClick={() => api.weather()}>Weather</button>;
}
