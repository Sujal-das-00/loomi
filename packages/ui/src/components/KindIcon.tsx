import { AppWindow, Box, Braces, Cloud, Component, CornerDownLeft, Database, GitBranch, Globe, Minus, Repeat, Send, Share2, ShieldCheck, TriangleAlert, Webhook } from 'lucide-react';
import type { ComponentType } from 'react';
import { KINDS, type Kind } from '../lib/scene';

const ICONS: Record<Kind, ComponentType<{ size?: number; color?: string; className?: string }>> = {
  page: AppWindow,
  component: Component,
  hook: Webhook,
  state: Share2,
  request: Send,
  endpoint: Globe,
  middleware: ShieldCheck,
  function: Braces,
  db: Database,
  external: Cloud,
  loop: Repeat,
  branch: GitBranch,
  step: Minus,
  try: Box,
  exit: CornerDownLeft,
  error: TriangleAlert,
};

export function KindIcon({ kind, size = 14 }: { kind: Kind; size?: number }) {
  const Icon = ICONS[kind];
  return <Icon size={size} color={KINDS[kind].color} className="shrink-0" aria-hidden />;
}
