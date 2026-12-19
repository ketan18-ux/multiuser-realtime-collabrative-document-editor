import { Link } from 'react-router';
import { formatFullDateTime, formatRelativeTime } from '../../utils/formatters.js';

export function DocumentCard({ document, onRename, onDelete }) {
  const previewText = document.preview?.trim() || 'Empty document';
  const isOwner = document.permission === 'owner';

  return (
    <article className="group flex flex-col justify-between rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-5 shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#684C39] hover:shadow-[0_1px_0_rgba(255,248,240,0.30)_inset,0_16px_32px_-8px_rgba(58,39,26,0.44),0_6px_12px_-3px_rgba(58,39,26,0.25)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:shadow-xs dark:hover:translate-y-0 dark:hover:border-slate-700 dark:hover:shadow-md">
      <div>
        <div className="flex items-start justify-between gap-2">
          <Link
            to={`/documents/${document.id}`}
            className="line-clamp-1 text-base font-semibold text-[#FFFBF5] hover:text-[#FFE4B5] dark:text-white dark:hover:text-blue-400"
          >
            {document.title}
          </Link>
          {!isOwner && (
            <span className="shrink-0 rounded-full bg-[#6F5340]/90 px-2 py-0.5 text-[11px] font-medium text-[#F5ECE1] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] dark:bg-slate-800 dark:text-slate-300 dark:shadow-none">
              {document.permission === 'edit' ? 'Can edit' : 'View only'}
            </span>
          )}
        </div>

        <Link
          to={`/documents/${document.id}`}
          className="mt-2 block line-clamp-2 min-h-[2.5rem] text-sm text-[#F2E7DB] dark:text-slate-400"
        >
          {previewText}
        </Link>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-[#A1816B]/60 pt-3 text-xs text-[#EFE3D5] dark:border-slate-800 dark:text-slate-400">
        <span title={formatFullDateTime(document.updatedAt)}>
          Edited {formatRelativeTime(document.updatedAt)}
        </span>

        <div className="flex items-center gap-1">
          <Link
            to={`/documents/${document.id}`}
            className="rounded-md px-2 py-1 font-medium text-[#FFE4B5] transition-colors hover:bg-[#6F5340]/80 dark:text-blue-400 dark:hover:bg-blue-950/60"
          >
            Open
          </Link>
          {document.permission !== 'view' && (
            <button
              type="button"
              onClick={() => onRename(document)}
              className="rounded-md px-2 py-1 font-medium text-[#F7EFE6] transition-colors hover:bg-[#6F5340]/80 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Rename
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              onClick={() => onDelete(document)}
              className="rounded-md px-2 py-1 font-medium text-[#FFD1CC] transition-colors hover:bg-[#6F5340]/80 dark:text-red-400 dark:hover:bg-red-950/50"
            >
              Delete
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
