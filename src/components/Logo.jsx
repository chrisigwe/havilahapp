export default function Logo({ className = '' }) {
  // Four-quadrant suite mark — several departments (rooms, bar,
  // restaurant, stock) held together as one suite, using the app's
  // full accent palette rather than a single amber tone. Not
  // currentColor — the original single-tone boxes could inherit
  // text-amber from their container, but a four-color mark can't work
  // that way, so callers no longer need to (and shouldn't) pass a
  // text-* color class.
  //
  // The fills read the palette VARIABLES rather than the hex values
  // they used to carry (19 December 2026), so a branch running its own
  // template gets the mark in its own colours instead of Havilah's
  // amber. Havilah's values are unchanged, so Havilah's mark is.
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <rect x="16" y="16" width="13.5" height="13.5" rx="3" fill="var(--color-amber)" />
      <rect x="34.5" y="16" width="13.5" height="13.5" rx="3" fill="var(--color-leaf)" />
      <rect x="16" y="34.5" width="13.5" height="13.5" rx="3" fill="var(--color-clay)" />
      <rect x="34.5" y="34.5" width="13.5" height="13.5" rx="3" fill="var(--color-amber)" />
    </svg>
  )
}
