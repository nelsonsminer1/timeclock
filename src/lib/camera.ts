// Optional punch photos. The front camera stays open while photos are on, so
// taking a picture at the moment of the punch is instant.

import { useCallback, useEffect, useRef, useState } from 'react';

export interface Camera {
  stream: MediaStream | null;
  error: string | null;
  capture(): Promise<Blob | null>;
}

export function useCamera(enabled: boolean): Camera {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('This browser can’t use the camera.');
      return;
    }
    let cancelled = false;
    let current: MediaStream | null = null;

    const start = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false
        });
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        current = s;
        const v = document.createElement('video');
        v.muted = true;
        v.playsInline = true;
        v.srcObject = s;
        await v.play().catch(() => {});
        video.current = v;
        setStream(s);
        setError(null);
        // If the camera stops (tablet slept, permission revoked), start it again.
        s.getVideoTracks()[0]?.addEventListener('ended', () => !cancelled && setTimeout(start, 2000));
      } catch (e) {
        if (!cancelled) setError(e instanceof Error && e.name === 'NotAllowedError' ? 'Camera permission was denied.' : 'Camera not available.');
      }
    };
    void start();
    return () => {
      cancelled = true;
      current?.getTracks().forEach((t) => t.stop());
      video.current = null;
      setStream(null);
    };
  }, [enabled]);

  const capture = useCallback(async () => {
    const v = video.current;
    if (!v || v.readyState < 2 || !v.videoWidth) return null;
    const W = 320;
    const H = 240;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const scale = Math.max(W / v.videoWidth, H / v.videoHeight);
    const sw = W / scale;
    const sh = H / scale;
    ctx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, W, H);
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.7));
  }, []);

  return { stream, error, capture };
}
