/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// base './' keeps every path relative, so the same build works at the root of
// a Netlify site and under /<repo-name>/ on GitHub Pages.
export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Time Clock',
        short_name: 'Time Clock',
        description: 'Employee time clock kiosk. Keeps working offline.',
        start_url: './',
        scope: './',
        display: 'fullscreen',
        background_color: '#0b1220',
        theme_color: '#0b1220',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        globIgnores: ['pay-report.js'],
        navigateFallback: 'index.html'
      }
    })
  ],
  test: {
    include: ['src/**/*.test.ts', 'supabase/functions/_shared/**/*.test.ts']
  }
});
