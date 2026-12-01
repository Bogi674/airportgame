import { fileURLToPath, URL } from 'node:url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vitest/config';

const alias = (dir: string): string => fileURLToPath(new URL(`./src/${dir}`, import.meta.url));

export default defineConfig({
  plugins: [preact()],
  resolve: {
    alias: {
      '@sim': alias('sim'),
      '@render': alias('render'),
      '@ui': alias('ui'),
      '@data': alias('data'),
      '@shared': alias('shared'),
    },
  },
  worker: { format: 'iife' },
  build: { target: 'es2022', sourcemap: 'hidden', rollupOptions: { output: { inlineDynamicImports: true } } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Long sim tests run thousands of ticks; on a loaded 4 core machine they outgrow the 5 s default (owner, 2026-12-01).
    testTimeout: 30000,
  },
});
