import { useEffect, useRef, useState } from 'react';

// An on-screen keyboard for typing work notes on a touchscreen that has no
// keyboard of its own (the Raspberry Pi kiosk). A plugged-in keyboard works too.

const ROWS = [
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-'],
  ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '⌫'],
  ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', "'", '/'],
  ['⇧', 'z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '?']
];

/** Capitalize at the start and after a sentence ends. */
const startsSentence = (text: string) => text.trim() === '' || /[.!?]\s+$/.test(text);

export function TouchKeyboard({ value, onChange, max }: { value: string; onChange: (v: string) => void; max: number }) {
  const [shift, setShift] = useState<'auto' | 'on' | 'off'>('auto');
  const upper = shift === 'on' || (shift === 'auto' && startsSentence(value));
  const valueRef = useRef(value);
  valueRef.current = value;
  const repeat = useRef<{
    t?: ReturnType<typeof setTimeout>;
    i?: ReturnType<typeof setInterval>;
  }>({});

  const type = (ch: string) => {
    const v = valueRef.current;
    if (v.length >= max) return;
    if (ch === ' ' && (v === '' || v.endsWith(' '))) return; // no leading or double spaces
    onChange(v + ch);
    if (shift === 'on') setShift('auto');
  };
  const back = () => onChange(valueRef.current.slice(0, -1));
  const stopRepeat = () => {
    clearTimeout(repeat.current.t);
    clearInterval(repeat.current.i);
  };
  useEffect(() => stopRepeat, []);

  // A plugged-in keyboard types too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Backspace') {
        e.preventDefault();
        onChange(valueRef.current.slice(0, -1));
      } else if (e.key.length === 1) {
        e.preventDefault();
        const v = valueRef.current;
        if (v.length < max && !(e.key === ' ' && (v === '' || v.endsWith(' ')))) onChange(v + e.key);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onChange, max]);

  const key = 'flex min-h-14 flex-1 select-none items-center justify-center rounded-xl text-2xl font-semibold active:bg-white/30 short:min-h-12 short:text-xl';
  return (
    <div className="flex w-full flex-col gap-2 short:gap-1.5" role="group" aria-label="Keyboard">
      {ROWS.map((row, r) => (
        <div key={r} className="flex gap-2 short:gap-1.5">
          {row.map((k) => {
            if (k === '⌫') {
              return (
                <button
                  key={k}
                  type="button"
                  aria-label="Delete"
                  className={`${key} bg-white/20`}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    back();
                    stopRepeat();
                    repeat.current.t = setTimeout(() => (repeat.current.i = setInterval(back, 70)), 450);
                  }}
                  onPointerUp={stopRepeat}
                  onPointerLeave={stopRepeat}
                  onPointerCancel={stopRepeat}
                  onKeyDown={(e) => e.key === 'Enter' && back()}
                >
                  ⌫
                </button>
              );
            }
            if (k === '⇧') {
              return (
                <button
                  key={k}
                  type="button"
                  aria-label="Shift"
                  aria-pressed={upper}
                  className={`${key} ${upper ? 'bg-white text-slate-900' : 'bg-white/20'}`}
                  onClick={() => setShift(upper ? 'off' : 'on')}
                >
                  ⇧
                </button>
              );
            }
            const ch = upper ? k.toUpperCase() : k;
            return (
              <button key={k} type="button" className={`${key} bg-white/10`} onClick={() => type(ch)}>
                {ch}
              </button>
            );
          })}
        </div>
      ))}
      <div className="flex gap-2 short:gap-1.5">
        <button type="button" className={`${key} flex-[0_0_18%] bg-white/10`} onClick={() => type(':')}>
          :
        </button>
        <button type="button" aria-label="Space" className={`${key} bg-white/10 text-lg text-white/50`} onClick={() => type(' ')}>
          space
        </button>
        <button type="button" className={`${key} flex-[0_0_18%] bg-white/10`} onClick={() => type('&')}>
          &amp;
        </button>
      </div>
    </div>
  );
}
