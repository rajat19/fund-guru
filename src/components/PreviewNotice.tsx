import { FlaskConical } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Banner for pages that are design mocks: they render hardcoded sample figures,
 * not the signed-in user's investments, and nothing entered on them persists.
 */
export function PreviewNotice({ className }: { className?: string }) {
  return (
    <div
      role="note"
      className={cn(
        'mb-6 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
        className,
      )}
    >
      <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p>
        <strong>Preview on sample data.</strong> Everything on this page is a hardcoded example,
        not your investments, and nothing you enter here is saved.
      </p>
    </div>
  );
}
