import { DOCUMENT_CONTENT_MAX_LENGTH } from '@collab-editor/shared/constants';

export function sanitizeFilename(title, fallback = 'document') {
  const cleaned = String(title || '')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function triggerDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportAsMarkdown(title, content) {
  const filename = `${sanitizeFilename(title)}.md`;
  triggerDownload(filename, content ?? '', 'text/markdown;charset=utf-8');
  return filename;
}

export function exportAsText(title, content) {
  const filename = `${sanitizeFilename(title)}.txt`;
  triggerDownload(filename, content ?? '', 'text/plain;charset=utf-8');
  return filename;
}

export function exportAsHtml(title, content) {
  const safeTitle = escapeHtml(title || 'Untitled document');
  const safeBody = escapeHtml(content ?? '');
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #1e293b; }
    h1 { border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; }
    pre { white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; background: #f8fafc; padding: 16px; border-radius: 8px; border: 1px solid #e2e8f0; }
  </style>
</head>
<body>
  <h1>${safeTitle}</h1>
  <pre>${safeBody}</pre>
</body>
</html>
`;
  const filename = `${sanitizeFilename(title)}.html`;
  triggerDownload(filename, html, 'text/html;charset=utf-8');
  return filename;
}

export async function readImportedFile(file) {
  if (!file) {
    throw new Error('No file selected.');
  }
  if (file.size > DOCUMENT_CONTENT_MAX_LENGTH * 4) {
    throw new Error('File is too large to import.');
  }
  const text = await file.text();
  if (text.length > DOCUMENT_CONTENT_MAX_LENGTH) {
    throw new Error(
      `Imported content exceeds maximum length of ${DOCUMENT_CONTENT_MAX_LENGTH.toLocaleString()} characters.`,
    );
  }
  const baseName = file.name.replace(/\.[^.]+$/, '').trim();
  return {
    title: baseName || 'Imported document',
    content: text,
  };
}
