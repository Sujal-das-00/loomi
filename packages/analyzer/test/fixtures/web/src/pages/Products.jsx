import { useEffect, useState } from 'react';
import { api } from '../api';

export function ProductForm({ onSaved, ...rest }) {
  const [name, setName] = useState('');
  const save = async (event) => {
    event.preventDefault();
    await api.addProduct({ name });
    onSaved();
  };
  return <form onSubmit={save} {...rest}><input value={name} onChange={(e) => setName(e.target.value)} /></form>;
}

export function ProductsPage() {
  const [page, setPage] = useState(1);
  const [items, setItems] = useState([]);
  const reload = () => {
    api.products({ page }).then(setItems);
  };
  useEffect(() => {
    reload();
  }, [page]);
  return <section>{items.map((i) => <b key={i}>{i}</b>)}<ProductForm onSaved={reload} /></section>;
}

export function ProductPage(props) {
  useEffect(() => {
    api.product(props.id);
    api.stats();
  });
  return <img alt="" />;
}
