import express, { type Express } from 'express';

export function serveSpa(app: Express, mountPath: string) {
  app.get([mountPath, `${mountPath}/*`], (req, res) => {
    res.sendFile('index.html');
  });
}
serveSpa(express(), process.env.MOUNT!);
