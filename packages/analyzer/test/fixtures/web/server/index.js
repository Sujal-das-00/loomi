const express = require('express');
const app = express();
app.get('/api/v1/products', (req, res) => res.json([]));
app.post('/api/v1/products', (req, res) => res.json({}));
app.get('/api/v1/products/:id', (req, res) => res.json({}));
app.get('/api/v1/products/stats', (req, res) => res.json({}));
app.post('/api/v1/auth/login', (req, res) => res.json({}));
app.get('/api/v1/auth/me', (req, res) => res.json({}));
app.listen(1);
