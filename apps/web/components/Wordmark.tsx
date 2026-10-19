/** IZDAR logo: the original bar mark and the «IZDAR» wordmark. */
export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg className="brand-mark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 298 302" width={size} height={size} aria-hidden="true" focusable="false">
      <rect width="72" height="302" rx="6" fill="currentColor" />
      <rect x="113" width="72" height="97" rx="6" fill="currentColor" />
      <rect x="113" y="122" width="72" height="60" rx="6" fill="#2475FE" />
      <rect x="113" y="206" width="72" height="96" rx="6" fill="currentColor" />
      <rect x="226" width="72" height="302" rx="6" fill="currentColor" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <div className="wordmark">
      <LogoMark />
      <strong className="brand-name">IZDAR</strong>
    </div>
  );
}
