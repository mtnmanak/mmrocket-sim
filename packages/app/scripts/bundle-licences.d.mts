import type { Plugin } from 'vite';

export function bundleLicences(): { plugin: Plugin; workerPlugin(): Plugin };
