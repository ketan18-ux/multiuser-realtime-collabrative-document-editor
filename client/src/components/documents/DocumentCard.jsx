import { Link } from 'react-router';
import { formatFullDateTime, formatRelativeTime } from '../../utils/formatters.js';

export function DocumentCard({ document, onRename, onDelete, style }) {
  const previewText = document.preview?.trim() || 'Empty document';
  const isOwner = document.permission === 'owner';

  return (
    <article
      style={style}
      className="animate-fade-up group flex flex-col justify-between rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-5 shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] transition-all duration-300 ease-out hover:-translate-y-1 hover:scale-[1.015] hover:border-[#684C39] hover:shadow-[0_1px_0_rgba(255,248,240,0.30)_inset,0_18px_36px_-8px_rgba(58,39,26,0.46),0_6px_14px_-3px_rgba(58,39,26,0.26)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:shadow-xs dark:hover:-translate-y-1 dark:hover:scale-[1.015] dark:hover:border-slate-700 dark:hover:shadow-md"
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <Link
            to={`/documents/${document.id}`}
            className="line-clamp-1 text-base font-semibold text-[#FFFBF5] transition-colors duration-150 hover:text-[#FFE4B5] dark:text-white dark:hover:text-blue-400"
          >
            {document.title}
          </Link>
          {!isOwner && (
            <span className="shrink-0 rounded-full bg-[#6F5340]/90 px-2 py-0.5 text-[11px] font-medium text-[#F5ECE1] shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-transform duration-200 group-hover:scale-105 dark:bg-slate-800 dark:text-slate-300 dark:shadow-none">
              {document.permission === 'edit' ? 'Can edit' : 'View only'}
            </span>
          )}
        </div>

        <Link
          to={`/documents/${document.id}`}
          className="mt-2 block line-clamp-2 min-h-[2.5rem] text-sm text-[#F2E7DB] transition-opacity duration-200 group-hover:opacity-95 dark:text-slate-400"
        >
          {previewText}
        </Link>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-white/15 pt-3.5 text-xs text-[#F0E4D7] dark:border-slate-800 dark:text-slate-400">
        <span title={formatFullDateTime(document.updatedAt)}>
          Edited {formatRelativeTime(document.updatedAt)}
        </span>

        <div className="flex items-center gap-1.5">
          <Link
            to={`/documents/${document.id}`}
            className="rounded-lg bg-[#F7F3EC] px-2.5 py-1 font-semibold text-[#2F2118] shadow-[0_1px_2px_rgba(47,33,24,0.2)] transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-white active:translate-y-0 active:scale-95 dark:bg-transparent dark:px-2 dark:font-medium dark:text-blue-400 dark:shadow-none dark:hover:bg-blue-950/60"
          >
            Open
          </Link>
          {document.permission !== 'view' && (
            <button
              type="button"
              onClick={() => onRename(document)}
              className="rounded-lg bg-white/10 px-2.5 py-1 font-medium text-[#FFFBF5] transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-white/20 active:translate-y-0 active:scale-95 dark:bg-transparent dark:px-2 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Rename
            </button>
          )}
          {isOwner && (
            <button
              type="button"
              onClick={() => onDelete(document)}
              className="rounded-lg px-2 py-1 font-medium text-[#FDE4E1]/90 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-[#5A1F1A]/75 hover:text-white active:translate-y-0 active:scale-95 dark:text-red-400 dark:hover:bg-red-950/50"
            >
              Delete
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
