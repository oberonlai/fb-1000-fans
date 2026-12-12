// Local stand-in for the Hatch SDK component: a fixed strip covering the
// top safe-area inset (notch / status bar) so content scrolls beneath it.
export function SafeAreaTopScrim({ backgroundColor }: { backgroundColor?: string }) {
  return (
    <div
      aria-hidden
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: "env(safe-area-inset-top, 0px)",
        backgroundColor,
        pointerEvents: "none",
        zIndex: 50,
      }}
    />
  );
}
