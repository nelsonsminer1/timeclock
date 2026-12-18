import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App.tsx';
import './index.css';

registerSW({ immediate: true });

// Ask the browser not to evict this app's storage: unsynced punches live there.
void navigator.storage?.persist?.().catch(() => {});

// Keep a wall tablet's screen on while the clock is showing.
type WakeLock = { release(): Promise<void> };
let lock: WakeLock | null = null;
async function keepAwake() {
  try {
    const wl = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLock> } }).wakeLock;
    if (wl && document.visibilityState === 'visible' && !lock) {
      lock = await wl.request('screen');
      (lock as unknown as EventTarget).addEventListener?.('release', () => (lock = null));
    }
  } catch {
    // Not supported or not allowed yet; README covers Auto-Lock settings.
  }
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('pointerdown', keepAwake, { once: true });
void keepAwake();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
