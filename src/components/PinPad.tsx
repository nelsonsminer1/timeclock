import { useCallback, useEffect, useRef, useState } from 'react';

interface Props {
  /** Fixed length submits automatically; a range shows an OK key. */
  length: number | { min: number; max: number };
  onSubmit: (pin: string) => void | Promise<unknown>;
  label?: string;
  error?: string | null;
  disabled?: boolean;
  /** Bumped by the parent to clear the entry (e.g. after a wrong PIN). */
  resetKey?: number;
  size?: 'lg' | 'md';
}

export function PinPad({ length, onSubmit, label, error, disabled, resetKey = 0, size = 'lg' }: Props) {
  const [pin, setPin] = useState('');
  const fixed = typeof length === 'number';
  const max = fixed ? length : length.max;
  const min = fixed ? length : length.min;

  useEffect(() => setPin(''), [resetKey]);

  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;

  const submit = useCallback(
    (value: string) => {
      if (value.length >= min) void onSubmitRef.current(value);
    },
    [min]
  );

  // A fixed-length PIN submits itself a moment after the last digit.
  useEffect(() => {
    if (!fixed || pin.length !== max) return;
    const t = setTimeout(() => submit(pin), 120);
    return () => clearTimeout(t);
  }, [pin, fixed, max, submit]);

  const press = useCallback(
    (d: string) => {
      if (!disabled) setPin((p) => (p.length >= max ? p : p + d));
    },
    [disabled, max]
  );

  const back = useCallback(() => !disabled && setPin((p) => p.slice(0, -1)), [disabled]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') back();
      else if (e.key === 'Enter' && !fixed) submit(pin);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press, back, submit, fixed, pin]);

  const key = size === 'lg' ? 'h-20 text-4xl short:h-14 short:text-3xl lg:h-24' : 'h-16 text-3xl short:h-12 short:text-2xl';
  const dots = fixed ? max : Math.max(min, pin.length);

  return (
    <div className="w-full max-w-sm select-none short:max-w-xs">
      {label && <p className="mb-4 text-center text-xl font-semibold text-white/85 short:mb-2 short:text-lg">{label}</p>}
      <div className={`mb-2 flex h-6 items-center justify-center gap-4 ${error ? 'animate-shake' : ''}`} aria-label={`${pin.length} digits entered`}>
        {Array.from({ length: dots }, (_, i) => (
          <span key={i} className={`h-5 w-5 rounded-full border-2 ${i < pin.length ? 'border-white bg-white' : 'border-white/40'}`} />
        ))}
      </div>
      <p role="alert" className="mb-3 h-6 text-center text-base font-medium text-red-300 short:mb-1">
        {error ?? ''}
      </p>
      <div className="grid grid-cols-3 gap-3 short:gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" disabled={disabled} onClick={() => press(d)} className={`${key} rounded-2xl bg-white/10 font-semibold active:bg-white/25 disabled:opacity-40`}>
            {d}
          </button>
        ))}
        <button type="button" onClick={back} disabled={disabled || !pin} className={`${key} rounded-2xl text-2xl text-white/70 active:bg-white/10 disabled:opacity-30`} aria-label="Delete">
          ⌫
        </button>
        <button type="button" disabled={disabled} onClick={() => press('0')} className={`${key} rounded-2xl bg-white/10 font-semibold active:bg-white/25 disabled:opacity-40`}>
          0
        </button>
        {fixed ? (
          <span />
        ) : (
          <button type="button" disabled={disabled || pin.length < min} onClick={() => submit(pin)} className={`${key} rounded-2xl bg-brand text-2xl font-bold active:bg-brand-dark disabled:opacity-30`}>
            OK
          </button>
        )}
      </div>
    </div>
  );
}
