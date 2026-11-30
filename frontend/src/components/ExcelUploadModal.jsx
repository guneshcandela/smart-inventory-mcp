import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Download, FileSpreadsheet, LoaderCircle, TriangleAlert, Upload, X } from 'lucide-react';
import api, { apiError } from '../api/axiosClient';

const ACCEPT = '.xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Admin-only Excel importer shown inside the kiosk.
 * Uploads .xlsx/.xls/.csv to POST /api/import/excel -> MongoDB bulkWrite upsert (keyed by Unit ID).
 */
export default function ExcelUploadModal({ open, onClose, onImported }) {
  const inputRef = useRef(null);
  const [file, setFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!open) {
      setFile(null);
      setProgress(0);
      setUploading(false);
      setResult(null);
      setError('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && !uploading && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, uploading, onClose]);

  if (!open) return null;

  const pick = (f) => {
    if (!f) return;
    const ok = /\.(xlsx|xls|csv)$/i.test(f.name);
    setResult(null);
    if (!ok) {
      setError('Please choose an .xlsx, .xls or .csv file');
      setFile(null);
      return;
    }
    setError('');
    setFile(f);
  };

  const upload = async () => {
    if (!file) return;
    setUploading(true);
    setError('');
    setProgress(0);
    const form = new FormData();
    form.append('file', file);
    try {
      const { data } = await api.post('/import/excel', form, {
        timeout: 120000,
        onUploadProgress: (e) => e.total && setProgress(Math.round((e.loaded / e.total) * 100)),
      });
      setResult(data);
      onImported?.(data);
    } catch (err) {
      const data = err.response?.data;
      if (data && typeof data === 'object' && 'processed' in data) setResult(data);
      setError(apiError(err, 'Import failed'));
    } finally {
      setUploading(false);
    }
  };

  const downloadSample = async () => {
    setDownloading(true);
    try {
      const response = await api.get('/import/sample', { responseType: 'blob' });
      const url = URL.createObjectURL(response.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sample_inventory.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(apiError(err, 'Could not download the sample'));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4" role="dialog" aria-modal="true" aria-label="Sync Excel inventory">
      <div className="flex max-h-full w-full max-w-[720px] animate-slide-up flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex items-center gap-3 bg-kiosk-ink px-5 py-3 text-white">
          <FileSpreadsheet className="h-6 w-6 text-kiosk-amber" />
          <div className="flex-1">
            <p className="text-lg font-extrabold leading-tight">Sync Excel (.xlsx)</p>
            <p className="text-xs text-white/60">Admin only · upserts by Unit ID into MongoDB</p>
          </div>
          <button type="button" onClick={onClose} disabled={uploading} className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 active:scale-95 disabled:opacity-40" aria-label="Close">
            <X className="h-6 w-6" />
          </button>
        </div>

        <div className="scroll-touch flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pick(e.dataTransfer.files?.[0]);
            }}
            className={`flex min-h-[112px] w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-4 text-center transition ${
              dragging ? 'border-kiosk-red bg-red-50' : file ? 'border-emerald-400 bg-emerald-50' : 'border-slate-300 bg-slate-50 active:bg-slate-100'
            }`}
          >
            {file ? (
              <>
                <FileSpreadsheet className="h-9 w-9 text-emerald-600" />
                <p className="text-base font-bold text-slate-900">{file.name}</p>
                <p className="text-xs text-slate-500">{formatBytes(file.size)} · tap to choose a different file</p>
              </>
            ) : (
              <>
                <Upload className="h-9 w-9 text-slate-400" />
                <p className="text-base font-bold text-slate-800">Tap to choose a spreadsheet</p>
                <p className="text-xs text-slate-500">.xlsx, .xls or .csv · or drag &amp; drop</p>
              </>
            )}
          </button>
          <input ref={inputRef} type="file" accept={ACCEPT} className="hidden" onChange={(e) => pick(e.target.files?.[0])} />

          {uploading && (
            <div className="h-3 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-kiosk-red transition-all" style={{ width: `${Math.max(progress, 5)}%` }} />
            </div>
          )}

          {error && (
            <p className="flex items-start gap-2 rounded-2xl bg-red-50 p-3 text-sm font-medium text-red-700 ring-1 ring-red-200">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </p>
          )}

          {result && (
            <div className="space-y-3 rounded-2xl bg-slate-50 p-4 ring-1 ring-slate-200">
              <p className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <CircleCheck className="h-5 w-5 text-emerald-600" />
                {result.message} — {result.fileName}
                {result.sheetName ? ` (sheet “${result.sheetName}”)` : ''}
              </p>
              <div className="grid grid-cols-4 gap-2 text-center">
                {[
                  ['Inserted', result.inserted, 'text-emerald-600'],
                  ['Updated', result.updated, 'text-brand-600'],
                  ['Unchanged', result.unchanged, 'text-slate-700'],
                  ['Skipped', result.skipped, 'text-red-600'],
                ].map(([label, value, tone]) => (
                  <div key={label} className="rounded-xl bg-white p-2 ring-1 ring-slate-200">
                    <p className={`text-2xl font-extrabold ${tone}`}>{value ?? 0}</p>
                    <p className="text-[11px] font-semibold uppercase text-slate-500">{label}</p>
                  </div>
                ))}
              </div>
              {result.errors?.length > 0 && (
                <div>
                  <p className="mb-1 text-xs font-bold uppercase text-red-600">Rows skipped</p>
                  <ul className="max-h-28 space-y-1 overflow-y-auto text-xs text-slate-700">
                    {result.errors.slice(0, 20).map((e, i) => (
                      <li key={i}>
                        Row {e.row}
                        {e.unitId ? ` (${e.unitId})` : ''}: {e.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.warnings?.length > 0 && (
                <div>
                  <p className="mb-1 text-xs font-bold uppercase text-amber-600">Warnings</p>
                  <ul className="max-h-28 space-y-1 overflow-y-auto text-xs text-slate-700">
                    {result.warnings.slice(0, 20).map((w, i) => (
                      <li key={i}>
                        Row {w.row}
                        {w.unitId ? ` (${w.unitId})` : ''}: {w.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          <p className="text-xs text-slate-500">
            Columns: <strong>Device Key</strong>, <strong>Unit ID</strong>, Hostname, <strong>Device Name</strong>, Category, Location, Status, Quantity,
            Low Stock Threshold. Any other column (Vendor, Model…) is stored as extra fields. Blank cells never overwrite existing values.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 bg-white p-3 sm:p-4">
          <button
            type="button"
            onClick={downloadSample}
            disabled={downloading}
            className="kiosk-tap flex items-center gap-2 bg-slate-100 px-4 text-sm text-slate-700"
          >
            {downloading ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Download className="h-5 w-5" />}
            Sample template
          </button>
          <div className="ml-auto flex gap-2">
            <button type="button" onClick={onClose} disabled={uploading} className="kiosk-tap bg-white px-5 text-sm text-slate-700 ring-1 ring-slate-200">
              {result ? 'Done' : 'Cancel'}
            </button>
            <button
              type="button"
              onClick={upload}
              disabled={!file || uploading}
              className="kiosk-tap flex items-center gap-2 bg-kiosk-red px-6 text-base text-white disabled:opacity-40"
            >
              {uploading ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
              {uploading ? `Uploading ${progress}%` : 'Import'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
