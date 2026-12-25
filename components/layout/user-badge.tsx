/** Without a name it is a placeholder of the same size. */
export function UserBadge({ displayName }: { displayName?: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-8 w-8 items-center justify-center rounded-full bg-mint-100 text-xs font-bold text-mint-600">
        {displayName?.charAt(0).toUpperCase()}
      </div>
      <span className="hidden text-sm font-semibold text-text-primary sm:inline">
        {displayName}
      </span>
    </div>
  );
}
