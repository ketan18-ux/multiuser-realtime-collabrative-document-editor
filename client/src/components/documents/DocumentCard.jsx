import { Link } from 'react-router';
import { formatFullDateTime, formatRelativeTime } from '../../utils/formatters.js';

export function DocumentCard({ document, onRename, onDelete }) {
  const previewText = document.preview?.trim() || 'Empty document';
  const isOwner = document.permission === 'owner';

  return (
    <article className="group flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition-shadow hover:shadow-md dark:border-slate-800 dark:bg-slate-900">
      <div>
        <div className="flex items-start justify-between gap-2">
          <Link
            to={`/documents/${document.id}`}
            className="line-clamp-1 text-base font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
          >
            {document.title}
          </Link>
          {!isOwner && (
            <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {document.permission === 'edit' ? 'Can edit' : 'View only'}
            </span>
          )}
        </div>

        <Link
          to={`/documents/${document.id}`}
          className="mt-2 block line-clamp-2 min-h-[2.5rem] text-sm text-slate-500 dark:text-slate-400"
        >
          {previewText}
        </Link>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
        <span title={formatFullDateTime(document.updatedAt)}>
          Edited {formatRelativeTime(document.updatedAt)}
        </span>

        <div className="flex items-center gap-1">
          <Link
            to={`/documents/${document.id}`}
            className="rounded-md px-2 py-1 font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/60"
          >
            Open
          </Link>
          {document.permission !== 'view' && (
            <button
              type="button"
              onClick={() => onRename(document)}
              className="rounded-md px-2 py-1 font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Rename
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              onClick={() => onDelete(document)}
              className="rounded-md px-2 py-1 font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/50"
            >
              Delete
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
