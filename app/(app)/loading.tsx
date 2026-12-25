/** Generic placeholder for the secondary tabs. */
export default function AppLoading() {
  return (
    <div className="space-y-4 px-4 py-6" aria-busy="true">
      {[24, 40, 32].map((height, i) => (
        <div
          key={i}
          className="animate-pulse rounded-2xl bg-surface-raised"
          style={{ height: height * 4 }}
        />
      ))}
    </div>
  );
}
