import { APP_NAME } from '@collab-editor/shared/constants';

export function Logo({ size = 'md', showText = true }) {
  const boxSize = size === 'sm' ? 'h-7 w-7' : size === 'lg' ? 'h-10 w-10' : 'h-8 w-8';
  const textSize = size === 'sm' ? 'text-base' : size === 'lg' ? 'text-xl' : 'text-lg';

  return (
    <span className="group inline-flex items-center gap-2.5">
      <svg
        className={`${boxSize} shrink-0 transition-transform duration-300 ease-out group-hover:scale-105 group-hover:-rotate-3 group-active:scale-95`}
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
      >
        <rect
          width="64"
          height="64"
          rx="14"
          className="fill-[#2F2118] transition-colors duration-200 dark:fill-blue-500"
        />
        <path
          d="M18 16h19l9 9v23a2 2 0 0 1-2 2H18a2 2 0 0 1-2-2V18a2 2 0 0 1 2-2Z"
          fill="#ffffff"
        />
        <path d="M37 16v9h9" className="fill-[#D6C5B5] dark:fill-[#bfdbfe]" />
        <rect
          x="22"
          y="31"
          width="20"
          height="3"
          rx="1.5"
          className="fill-[#2F2118] dark:fill-blue-600"
        />
        <rect
          x="22"
          y="38"
          width="14"
          height="3"
          rx="1.5"
          className="fill-[#896A55] dark:fill-blue-400"
        />
      </svg>
      {showText && (
        <span
          className={`${textSize} font-semibold tracking-tight text-[#2F2118] transition-colors duration-200 dark:text-white`}
        >
          {APP_NAME}
        </span>
      )}
    </span>
  );
}
