const api = (path: string, init?: any) => fetch(path, init);

export default function Page({ orders }: any) {
  const load = async () => { await fetch('/api/orders/' + 1); };
  // Near miss: each click sends one request.
  return (
    <ul onClick={load}>
      {orders.map((order: any) => (
        <li key={order.id} onClick={() => api(`/api/orders/${order.id}`)}>x</li>
      ))}
    </ul>
  );
}
